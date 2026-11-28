import { RequestError } from './errors'

export function normalizeTag(value: string): string {
  const tag = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (tag.length < 1 || tag.length > 40)
    throw new RequestError('A tag must contain 1 to 40 ASCII letters, digits, or hyphens after normalization.')
  return tag
}
