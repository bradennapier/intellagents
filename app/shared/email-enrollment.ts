/** @packageDocumentation Keep the public signup routes and their short-lived cookie consistent across both servers. */
export const enrollmentRoot = '/auth/enroll/'
export const enrollmentRoutes = {
  email: enrollmentRoot + 'email',
  passkey: enrollmentRoot + 'passkey',
  options: enrollmentRoot + 'options',
  save: enrollmentRoot + 'save',
  script: enrollmentRoot + 'passkey.js',
} as const

export const enrollmentCookie = (port: string) => '__Host-intelligents-' + (port || '443') + '.email_setup'
