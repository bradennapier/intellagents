/** @packageDocumentation Routes used by the Google account chooser and the development proxy. */
export const googlePromptPath = '/auth/google'
export const googlePromptScript = '/auth/google/client.js'
export const googlePromptFinish = '/auth/one-tap/callback'
export const googlePromptCookie = (port: string) => '__Host-intelligents-' + (port || '443') + '.google_prompt'
