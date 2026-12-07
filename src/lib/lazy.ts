import { lazy, type ComponentType } from 'react'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyNamed<T extends Record<string, any>, K extends keyof T>(
  loader: () => Promise<T>,
  key: K,
) {
  return lazy(async () => {
    const mod = await loader()
    return { default: mod[key] as ComponentType<T[K] extends ComponentType<infer P> ? P : never> }
  })
}
