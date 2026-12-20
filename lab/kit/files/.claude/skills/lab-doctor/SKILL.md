---
name: lab-doctor
description: Check that the lab is installed and live in this session: versions, settings, kit files and that every hook fires. Connor types /lab-doctor.
disable-model-invocation: true
---

# /lab-doctor

1. Run `npm run lab -- doctor`. It checks the kit files against the lock, the settings, the tool versions and GitHub's settings.
2. Start the `lab-scout` agent once with the prompt `Reply with the word ready.` Its only purpose is to make the subagent hooks fire.
3. Run `npm run lab -- doctor --canaries`. It lists each hook's last fire in this session.
4. Show both results as printed. For anything not green, show the fix the script names. Do not attempt a fix that edits kit, workflow or Claude settings files.
