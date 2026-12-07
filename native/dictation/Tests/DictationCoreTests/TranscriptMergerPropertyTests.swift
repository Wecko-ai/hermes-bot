import XCTest
@testable import DictationCore

/// Generated result sequences for `TranscriptMerger`, from a fixed seed so every run checks the same
/// 500 sequences. Guards `caf46e9`: the text said before a pause is never lost or shortened.
final class TranscriptMergerPropertyTests: XCTestCase {
    private static let seed: UInt64 = 20_261_207
    private static let sequences = 500

    /// SplitMix64: small, deterministic, the same on every machine.
    private struct Generator {
        var state: UInt64
        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
        mutating func below(_ bound: Int) -> Int { Int(next() % UInt64(bound)) }
        mutating func pick<T>(_ items: [T]) -> T { items[below(items.count)] }
    }

    private static let vocabulary = ["one", "two", "three", "orion", "iris", "nova", "Vega", "sage", "the", "a", "test", "again"]
    private static let punctuation = ["", "", "", ".", ",", "!", "?"]
    private static let gaps: [TimeInterval] = [0.1, 0.3, 0.79, 0.8, 1.2, 3.0]

    private static func sentence(_ random: inout Generator, words count: Int) -> String {
        (0..<count).map { _ in random.pick(vocabulary) + random.pick(punctuation) }.joined(separator: " ")
    }

    /// One recognizer result: usually a phrase, sometimes empty or blank, sometimes padded with spaces.
    private static func result(_ random: inout Generator, previous: String) -> String {
        switch random.below(10) {
        case 0: return random.pick(["", "  ", "\n"])
        case 1, 2, 3:
            // A revision or extension of the previous result.
            let kept = TranscriptMerger.words(previous).prefix(random.below(4) + 1).joined(separator: " ")
            return kept.isEmpty ? sentence(&random, words: 1) : "\(kept) \(sentence(&random, words: random.below(3)))"
        case 4: return " \(sentence(&random, words: random.below(4) + 1)) "
        default: return sentence(&random, words: random.below(6) + 1)
        }
    }

    private func forEachSequence(_ check: (_ steps: [(String, TimeInterval)]) -> Void) {
        var random = Generator(state: Self.seed)
        for _ in 0..<Self.sequences {
            var steps: [(String, TimeInterval)] = []
            var previous = ""
            for _ in 0..<(random.below(12) + 1) {
                let text = Self.result(&random, previous: previous)
                if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { previous = text }
                steps.append((text, random.pick(Self.gaps)))
            }
            check(steps)
        }
    }

    func testWhatCameBeforeAnUpdateIsNeverLost() {
        forEachSequence { steps in
            var merger = TranscriptMerger()
            for (text, gap) in steps {
                let committedBefore = merger.committed
                let transcriptBefore = merger.transcript
                let sent = merger.update(text, gap: gap)
                XCTAssertEqual(sent, merger.transcript)
                // The words of the committed segments stay at the head of the transcript.
                XCTAssertTrue(
                    TranscriptMerger.words(sent).starts(with: TranscriptMerger.words(committedBefore)),
                    "lost committed text in \(steps)"
                )
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    XCTAssertEqual(sent, transcriptBefore, "an empty result changed the transcript in \(steps)")
                }
            }
        }
    }

    func testTranscriptEndsWithTheLatestResult() {
        forEachSequence { steps in
            var merger = TranscriptMerger()
            var latest = ""
            for (text, gap) in steps {
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { latest = trimmed }
                XCTAssertTrue(merger.update(text, gap: gap).hasSuffix(latest), "latest result missing in \(steps)")
            }
        }
    }

    func testCommittedOnlyGrowsByWholeSegmentsOrResets() {
        forEachSequence { steps in
            var merger = TranscriptMerger()
            var lastSegment = ""
            for (text, gap) in steps {
                let before = merger.committed
                merger.update(text, gap: gap)
                let after = merger.committed
                let grown = TranscriptMerger.join(before, lastSegment)
                // A short gap is never a restart: nothing new is committed.
                if gap < TranscriptMerger.restartGap {
                    XCTAssertTrue(after == before || after.isEmpty, "short gap committed text in \(steps)")
                } else {
                    XCTAssertTrue(after == before || after == grown || after.isEmpty, "unexpected commit in \(steps)")
                }
                // A reset only happens when the new result already holds every earlier segment.
                if after.isEmpty && !before.isEmpty {
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    XCTAssertTrue(TranscriptMerger.words(trimmed).starts(with: TranscriptMerger.words(before)), "reset dropped text in \(steps)")
                }
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { lastSegment = trimmed }
            }
        }
    }

    func testCumulativeRecognizerIsLeftAlone() {
        // A recognizer that keeps the whole text: each result starts with the words of the previous one.
        var random = Generator(state: Self.seed ^ 0xA5A5)
        for _ in 0..<Self.sequences {
            var merger = TranscriptMerger()
            var text = ""
            for _ in 0..<(random.below(10) + 1) {
                text = text.isEmpty ? Self.sentence(&random, words: 1) : "\(text) \(Self.sentence(&random, words: random.below(3) + 1))"
                XCTAssertEqual(merger.update(text, gap: random.pick(Self.gaps)), text)
                XCTAssertEqual(merger.committed, "")
            }
        }
    }

    func testSameSequenceSameTranscript() {
        forEachSequence { steps in
            var first = TranscriptMerger()
            var second = TranscriptMerger()
            for (text, gap) in steps {
                XCTAssertEqual(first.update(text, gap: gap), second.update(text, gap: gap))
            }
        }
    }
}
