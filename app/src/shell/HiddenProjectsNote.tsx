import { Link } from '@tanstack/react-router'
import { hiddenProjects, useProjectSettings } from '../data/project-links'

/**
 * The shell line "N projects are hidden. Show them" while the owner hides a project (spec settings-onboarding M3).
 * - Every page leaves out the data of a hidden project, so this line says why a page can show fewer sessions.
 * - It names no project: a screen recording shows the count only.
 */
export function HiddenProjectsNote() {
  const { data } = useProjectSettings()
  const count = hiddenProjects(data).length
  if (count === 0) return null
  return (
    <p className="hidden-projects-note">
      {count === 1 ? '1 project is hidden.' : `${count} projects are hidden.`} <Link to="/settings">Show them</Link>
    </p>
  )
}
