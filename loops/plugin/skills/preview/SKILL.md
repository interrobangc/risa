---
name: preview
description: How to show the user a picture or a mock by a link. Open it before you show the user an image, a screenshot, a video or a mock, or ask them about a look.
---

# Showing a picture or a mock

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

The user looks on their phone, where a file path opens nothing. Give them a link:

1. **Make it:** `risa preview <file or folder>`. Its first line is the link. For a page, give the folder with its styles, scripts and pictures, not the page alone: its `index.html` opens, and relative links work. A folder of pictures with no page opens as one that shows them all.
2. **Read what it left out:** hidden files and symlinks. A page that needs one won't work.
3. **Put the link in the question or the message,** in the text itself, never a path. Say in words what it shows.

**The store is temporary:** a preview is deleted 14 days after it was made. Keep the original where it lasts (the repo, the inbox store's research). When the user comes back to it later, make the preview again and send the new link.

**A link opens** only while the machine that made it is awake and the user's phone is on Tailscale. It goes by the machine's Tailscale HTTPS name. Where the command says it goes by the address over plain http, it opens all the same, but a mock's camera or clipboard won't work.

**Never:**

- start a web server for this, or change Tailscale's settings: the preview server sets its one line itself. When the command fails it says why, so follow that, or tell the user what it says.
- put a secret or a real person's data in a preview: whoever has the link on the user's tailnet can open it.

**A running app** is not a preview: `risa doc services`.

## This project's steps

!`risa doc preview --extras || true`
