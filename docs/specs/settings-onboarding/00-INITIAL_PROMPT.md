# Initial prompt

Received 2026-12-07. The request, word for word.

> Ok now we need to improve the settings GREATLY so you need to autonomusly spec out the solution here...
>
> 1. on first login it will open the settings modal and start scanning for projects, transcripts, etc -- but it won't automatically start ingesting all projects...
> 2. there should be a toggle that lets user turn on "ingest all discovered projects and sessions"
> 3. user should be shown each discovered project and whatever details are useful to richly present them with an understanding of what was discovered that can be used...
> 4. during setup OR AFTER user should be able to alias a project
>    1. discovered projects should also mention what providers and stats the project has ... folders, if found on more than one machine, git repo, last activity, etc
> 5. actually perhaps onboarding should START with AI Provider Setup (optional) and walk the user through (remember always /asd-ste100 concise language and /modern-web-guidance so this needs to be a really easy painless process
>    1. whatever we can do to automatically suport cliproxy if thats possible and easy so it uses their subs right?
>    2. otherwise we should allow them to connect Ask agent however you think needs to be done?
>    3. def open router would be good to support (and any ACP or openapi compat or claude compat) - i think tanstack/ai help shere anyway
>    4. We want this because of a lot of things... user should be able to setup their providers and models with ease then assign them to our agentic-first features if they want them
>       1. - each project should allow user to opt into have their agent do the hook analysis/monitoring since i think that feature doesnt work today?
>       2. - each project should be able to setup a model for thread title and short /asd-ste100 summary -- the user should also be able to choose to only title sessions if it needs one (t3 code gives us titles already so no need to re-title then!)
>       3. Ask agent default model and provider user wants would be part of this !
>       4. Allow user to have their Ask Agent do a summary on each project to show in the discovery page and/or on the projects page...
>    5. user should be able to hide projects and all their sessions and such in settings temporarily - like if i want to do screencast but dont want my personal projects in it!
>
> by the way i noticed for the openrouter i used grok and you didnt use any icon for that agent... -- lets probably just use these Read https://lobehub.com/icons/skill.md and follow the instructions to use @lobehub/icons

## Notes

- The icon skill address in the request answers 404. The working entry point is `https://icons.lobehub.com/skills.md`, linked from `https://icons.lobehub.com/llms.txt`.

## Steering

### 2026-12-07

> when a spec is written and you had a subagent fresh adversarial review confirm the plan you need to get it to draft PR on both repos... dont just go silent

> by the way - user should also be able to delete a session and all its context if needed - like to remove a session where a secret leaked etc
