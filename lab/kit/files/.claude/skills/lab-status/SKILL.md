---
name: lab-status
description: Show where the lab stands: the current change, its spend, open pull requests, and audit flags. Connor types /lab-status, usually on Fridays.
disable-model-invocation: true
---

# /lab-status

1. Run `npm run lab -- status` and show what it prints.
2. If the homebase-lab connector is available, call its `lab_status` tool and show its flags, the age of the last audit and the month's spend against the caps. If the tool is not there, say so in one line.

Report only what the two print. Do not start or change any work.
