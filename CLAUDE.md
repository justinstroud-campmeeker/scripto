# Intro

I want to create a simple, streamlined app for writing scripts for small, episodic comedy content. Similar to a tiny sitcom.

# Features

Based on Electron framework.
Has a sidebar similar to VS Code on the left with the following sections:
    - Series
      - Title, Background, Timeline, Notes
    - Characters
      - Add/Edit/Delete characters. Allows traits, description, actor name
    - Episodes
      - Scripts
        - Each script can have one or more scenes. Each scene can have one or more lines or stage directions

## Script Screen

Adding lines should be easy and quick; you can select the speaker, and type the content of the lines. Lines can also be stage directions, with no speaker


# Workflow

`main` is protected: every change reaches it through a pull request, with no direct pushes.
GitHub can't enforce approvals here, because Claude's sessions act through the owner's own
GitHub account and nobody can approve their own pull request. So approval works by agreement:

- **Claude's pull requests:** work on a `claude/<topic>` branch made from the latest `main`, push
  it, and open a pull request. Never merge it until the owner says so, in chat or in a comment on
  the pull request.
- **The owner's pull requests:** when asked, review the change and post the verdict as a comment
  on the pull request: approve, or what to fix first. Merge only when the owner asks.
- Don't push to `main`, force-push to a branch someone else is using, or change repository
  settings.
