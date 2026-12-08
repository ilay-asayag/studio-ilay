# Game Studio Hub

**https://ilay-asayag.github.io/studio-ilay/**

A landing page (by Studio Ilay) for four small games, all playable in the browser:

- **Powder Dash** (`powder-dash/`): the Unity WebGL build. The data file is stored gzipped in pieces (GitHub's
  100 MB file limit); the page joins and unzips them in the browser before Unity reads them.
- **Throne Rock**: links to https://ilay-asayag.github.io/throne-rock-play/.
- **Sky Swish** (Floppy Dunk, `sky-swish/`): a settings page with switches for hearts, boosters, tricky hoops,
  pipes, sideways hoops, squeeze zones, the ceiling, nets, rim bounce, combo scoring, solid made hoops, starting
  balls, the ceiling-and-floor look, the glider, see-through hoops and the bot. The defaults are the shipped rules
  (fd7, which took in Guy's Cut: no nets, soft rims, pipes and sideways hoops). It opens
  https://ilay-asayag.github.io/floppy-dunk/ with the matching URL switches and remembers the choices.
- **Knife Storm** (`spin-strike/`): the Unity WebGL build.
- **Flick Kick** (`flick-kick/`): the Unity WebGL build (gzip, decompressed in the browser). `flick-kick/?mode=bin`
  opens the In the bin mode (flick into a bin, read the wind). Source: `Play-Perfect/platform-games-flick-kick`.

Compiled builds and static pages only; no source code.

Ratings and reviews for the Play Perfect team live in a claude.ai page: https://claude.ai/artifact/GmNWp2tFnx1vXH1kw65rDA
