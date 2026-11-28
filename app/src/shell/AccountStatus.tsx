import { useExplorerAccount } from '../data/account'

/** Up to 2 initials of a user name: "Alex Rivera" gives "AR", "preview" gives "PR". */
const initials = (name: string): string => {
  const words = name
    .trim()
    .split(/[\s._@-]+/)
    .filter(Boolean)
  const letters = words.length > 1 ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}` : name.trim().slice(0, 2)
  return letters.toUpperCase()
}

/** The signed-in account at the foot of the rail and of the phone "More" sheet: an avatar with the initials, then the user name. */
export function AccountStatus() {
  const account = useExplorerAccount()
  if (account.isError)
    return (
      <a className="account-chip" href="/auth/login">
        Sign in to intelligents
      </a>
    )
  if (!account.data) return <span className="account-chip">Checking your account…</span>
  return (
    <span className="account-chip" title={`Signed in as ${account.data.username}`}>
      <span className="account-avatar" aria-hidden="true">
        {initials(account.data.username)}
      </span>
      <span className="account-name">
        <span className="visually-hidden">Signed in as </span>
        {account.data.username}
      </span>
    </span>
  )
}
