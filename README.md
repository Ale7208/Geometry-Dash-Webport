# Geometry Dash Webport

<img width="960" height="540" alt="In-game screenshot" src="https://github.com/user-attachments/assets/081fad5c-7e96-46fe-981a-7f54fb62e6df" />

</p>

> A browser version of Geometry Dash that lets you play without installing anything.

## Play Online

**[Play Geometry Dash](https://gd-webport.pages.dev/)**

Open the link, wait for the game to load, and start playing.

**Offline support:**
- **Downloaded version:** The first load requires an Internet connection. Download `index.html`, open it in your browser while online, and let the game finish loading. After that, you can reopen the same file without an Internet connection.
- **Hosted version:** After the first complete online load, a Service Worker caches the necessary game files, allowing you to play offline. This requires the browser to retain the cached files.

Online features, such as searching for and accessing online levels, still require an Internet connection.

### Official URL

My official URL is always **https://gd-webport.pages.dev/** and it will never change. If you find a similar URL that only changes one character or has a minimal difference, it is not mine. Any `.pages.dev` address is a subdomain that anyone can create with Cloudflare Pages, so those domains don't belong to me. If you want to play my version, only trust this link.

## Updating

The online version is updated whenever changes are published.

### Using a downloaded copy?

Keep in mind that a downloaded copy can also become outdated. I sometimes change the game's assets to make improvements, optimizations, and other tweaks, and an older copy may become incompatible with the new assets or with the current online version. When that happens, the game can look different or stop working as expected. If you run into that, try the online version first or download the latest [index.html](index.html).

Downloaded files and forks don't update automatically. To get the latest version, you can:

* **Play online:** Open the [webport](https://gd-webport.pages.dev/).
* **Download the latest file:** Open [index.html](index.html) in this repository, click the download icon, and open the file in your browser.

You can delete older downloaded copies once you've switched to the new version.

## Requirements

* An up-to-date web browser.
* JavaScript enabled.
* A compatible computer, tablet, or smartphone.
* An Internet connection for the initial load and online features.
* A browser with WebAssembly JavaScript Promise Integration (JSPI)

## Browser Compatibility

The webport is intended for modern browsers on both desktop and mobile devices.

| Browser                       | Compatibility    |
| ----------------------------- | ---------------- |
| Google Chrome                 | Supported        |
| Microsoft Edge                | Supported        |
| Mozilla Firefox               | Supported        |
| Brave                         | Supported        |
| Other Chromium-based browsers | Likely supported |

The game can also be played on mobile phones. Performance, controls, and compatibility may vary depending on your device and browser.

## Game Information

| Feature               | Details               |
| --------------------- | --------------------- |
| Name                  | Geometry Dash Webport |
| Type                  | Webport / HTML        |
| Geometry Dash version | 2.2091                |
| Platform              | Web browser           |
| Technologies          | HTML5, JavaScript     |

## Mobile Support

The port runs on phones and tablets with touch controls, plus these
mobile-specific behaviours:

* **Safe areas and dynamic viewport:** the frame accounts for notches, rounded
  corners and gesture bars, and no longer jumps when the mobile URL bar
  collapses. Pull-to-refresh and iOS rubber-banding are disabled so they cannot
  interrupt a run.
* **Pinch-zoom:** suppressed on iOS, where `user-scalable=no` is ignored.
* **Keyboard button (⌨):** the search bar, level names and account login are
  drawn inside the canvas, so mobile browsers never show a keyboard. Tap ⌨ to
  open the system keyboard and type; Backspace, Enter and Escape work as usual.
* **Pause button (⏸):** on mobile, it sends Escape to open the pause menu while
  a level is running.
* **Saving:** progress is also flushed on `pagehide`, which is the only reliable
  hook on iOS Safari.
* **Performance:** MSAA is disabled (the largest avoidable GPU cost at 1080p)
  and the render buffer can be scaled down before boot.

  Thanks @CloudCompile for contributing and making mobile support possible.

## Troubleshooting

**Blank screen:** Reload the page using `Ctrl + F5`.

**The game gets stuck loading on the first visit:** Check your Internet connection and try again.

**The game won't load offline:** Make sure you have previously opened the game while connected to the Internet and allowed it to finish loading completely. If you're using the downloaded version, open `index.html`. If you're using the hosted version, open the game through the official URL using the same browser you used for the initial load.

**Low performance:** Close other applications or try another browser. If the game still lags, add `?res=low` to the end of the address you normally use to open it. For example, if you play online, it would look like `https://gd-webport.pages.dev/?res=low`. If you use a downloaded copy, add it to the end of that file's address instead. If you don't add `?res=`, the game always runs at high quality by default.

**Changes aren't showing up:** Force a reload with `Ctrl + F5`.

**An old downloaded copy isn't working:** Try the online version or download the latest `index.html` file.

If the problem continues, it could be related to your browser or the service hosting the game.

## Online levels show "no levels" (blocked network)

The game reaches Geometry Dash's servers (`boomlings.com`) through proxy servers on `vercel.app` and `workers.dev`. Some school, work or regional networks block all of those domains, so searches always come back empty.

To fix this, the project has a **same-site relay**. It's a small server function served at `/__proxy` on the same website as the game. If your network can load the game, it can also reach the relay. The relay then contacts the Geometry Dash servers from the hosting provider's side, where your network filter doesn't apply. The page always tries the relay first. If the site has no relay (for example GitHub Pages or a downloaded `index.html`), the page detects that and uses the old proxies.

Host your copy (or your fork) on one of these and the relay works with no further setup:

* **Cloudflare Pages:** create a Pages project from the repository, with no build command and `/` as the output directory. `functions/__proxy.js` is picked up automatically. The relay makes a direct server-side request to the configured Geometry Dash host. Requests from other origins are rejected unless the relay operator explicitly adds those origins to `GD_ALLOWED_ORIGINS`. Boomlings may reject requests from the hosting provider's network with Cloudflare Error 1005 (ASN blocked); the relay cannot override that restriction. Resolving it requires the service operator to allow the hosting network or provide an authorized endpoint.
* **Vercel:** import the repository with the "Other" framework preset and no build command. `api/proxy.js` uses a default Node.js request handler and `vercel.json` rewrites `/__proxy` to it.
* **Any Node.js host (Render, Railway, a VPS):** run `node server.js` (Node 18+, `PORT` defaults to 8080). It serves the game and the relay. Running it on your own computer *inside* the blocked network won't help, because its requests would be blocked too.

Check that it's working by opening `https://<your-site>/__proxy`. It should say `gd relay ok`.

The relay only forwards to the allowlisted Geometry Dash hosts (Boomlings, RobTop, the song CDN and Newgrounds), rejects cross-origin callers by default, blocks HTTPS-to-HTTP redirects, cancels intermediate redirect bodies, limits request bodies to 5 MB and responses to 20 MB, and stops after a short overall timeout. A separately hosted relay can allow a specific Webport origin by setting `GD_ALLOWED_ORIGINS` to a comma-separated list of exact origins (for example `https://gd-webport.pages.dev`); only do this for origins you trust. The relay sends `X-Content-Type-Options: nosniff` and sandboxes upstream document responses. It is not a general-purpose proxy. The current relay attempts a direct connection only; it does not provide a supported way to bypass upstream network access restrictions. If Boomlings returns Cloudflare Error 1005, the hosting provider's ASN is being denied and only the service operator can authorize that network or provide an approved endpoint. Vercel's function timeout is configured to 10 seconds.

**Using a relay hosted somewhere else:** if you play from a downloaded `index.html` or a host without a relay, add `?relay=https://<site-with-relay>` to the address once. The page asks you to confirm, then remembers your choice. `?relay=off` removes it.

## URL parameters

Parameters are small options you add to the end of the game's web address to change how it runs. You don't need to install anything. Just add them to the link and press Enter.

The first one starts with `?`. If you want to use more than one, join them with `&`. Example: `https://gd-webport.pages.dev/?res=low&noauto`

### For players

| Parameter | What it does |
|---|---|
| `?res=low` | Lowers the game's resolution to about two thirds of normal. The image looks a bit less sharp, but the game runs faster. Use this first if the game lags. |
| `?res=med` | Same idea, but a lighter reduction (three quarters of normal). |
| `?res=high` | Full resolution. |
| `?res=0.5` | Sets the resolution yourself. Use any number from 0.25 to 1, where 1 is full resolution and lower numbers are faster but blurrier. |
| `?res=auto` | Lets the game choose by itself (this is what happens if you don't add `?res`). |
| `?noauto` | Turns off the automatic saving that happens every so often. Use it only if you notice small freezes caused by autosave. Be careful: you may lose progress if the page closes. |
| `?perf` | Shows performance numbers (FPS, frame time, input delay, memory use and more) in a bar at the top of the screen. Useful to check how well the game runs on your device. |
| `?aa=1` | By default the game turns off edge smoothing (antialiasing) and asks your browser to use your high-performance graphics card, to run faster. This brings back your browser's normal behavior, which can look a bit smoother but may run slower. |

### Advanced and debugging

| Parameter | What it does |
|---|---|
| `?debug` | Turns on debug mode: shows a console on screen and records detailed technical messages. Useful when you report a bug in the Issues section. |
| `?debug&hostlog` | Only works together with `?debug`. Also sends some of the debug messages to the page's debug log. Meant for developers. |
| `?proxy=<address>` | Chooses which of the project's proxy servers (the intermediate servers the game uses to reach Geometry Dash's servers) you want to use. Only addresses from the project's built-in list are accepted, and your choice is saved in your browser. |
| `?relay=<site>` | Sends Geometry Dash requests through the `/__proxy` relay on another site you trust (see "Online levels show 'no levels'" above). The page asks you to confirm, and your choice is saved. `?relay=off` removes it. The game's own site is always tried first when it has a relay. |
| `?jobs=4` | Sets how many tasks the game runs at the same time, from 1 to 8 (default is 2). For advanced users. |
| `?noscramjet` | Turns off Scramjet, an extra tool the page can use to route its connections. Only try it if something fails to load. |
| `?sw=0` | Stops the page from registering its service worker (a background helper that browsers use, for example, to keep files saved for offline use). |
| `?noescfix` | Turns off a workaround for a crash that can happen when you press Esc on the Level Complete screen of official and online levels. Only try this if Esc behaves strangely. |

If you don't add `?res`, the game picks a resolution by itself depending on your device (devices with 4 GB of RAM or less get a lower one). If the game lags, try `?res=low`.

## Offline Mode and Limitations

Offline mode works for the downloaded `index.html` file and, since the mobile update, for the hosted version too: after one complete online load the page installs a small service worker (skip it with `?sw=0`) that keeps the game shell available, so the cached chapters can be opened with no connection.

Keep these limitations in mind:

* **Online levels:** Searching for and accessing online levels requires an Internet connection.
* **New songs:** Downloading new songs requires an Internet connection.
* **Browser cache:** Offline play depends on the cached game files remaining available.
* **Cleared site data:** If you clear your browser's cache or site data, you may need to load the game online again.
* **Browser changes:** The cached files are not automatically shared between browsers. Open the game in the same browser you used for the initial load.

Offline availability depends on your browser retaining the necessary files. It is not guaranteed if the cache is cleared or the browser removes stored resources.

## Reporting Bugs

Found a bug while playing? You can report it in the repository's Issues section to help improve the game.

**[Report a Bug](https://github.com/Ale7208/Geometry-Dash-webport/issues/new?template=bug-report.yml)**

When reporting a bug, please explain what happened and, if possible, how to reproduce it. **If the bug is visual, please include a screenshot** to help identify the issue.

### Contributing

I cannot guarantee that I will be able to fix every reported issue, as some problems may be beyond my programming knowledge or available resources.

If you have programming experience, you are welcome to contribute by submitting a Pull Request with fixes or improvements.

If you have a subscription to an AI coding tool such as **Claude Code**, you can also help me fix issues and develop improvements for the project.

If you don't have access to a paid tool, you can use a capable AI specialized in coding. Not all AI tools have the same programming abilities, so I recommend using reliable tools that can properly work with existing codebases.

All contributions are appreciated and will be reviewed before being merged into the project.

## Credits

* **RobTop Games:** Creator of the original Geometry Dash.
* **Bog:** Creator of the web port.
* **Ale7208:** Improvements and bug fixes.

Geometry Dash belongs to its respective creator. This is an unofficial port and is not affiliated with or endorsed by RobTop Games.
