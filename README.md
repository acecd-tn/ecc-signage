# ECC signage

Digital signage and emergency alerts for the Emergency Communications Center's screens: designed slides,
pictures, videos, announcements, web pages, upcoming calendar events, QR codes, a clock, countdowns to a date and
time, live video (an SDI feed through a USB capture box, or an encoder's stream), weather radar loops and severe
weather outlooks (NOAA), and emergency alerts (National Weather Service, any CAP feed, or alerting systems that push
webhooks). Alerts always show above everything else.

It's one small Node.js program with no packages to install. Screens are plain web browsers.

```
signage screens ─────────► signage tool  :8090/signage          (the player, optionally ?p=<playlist>)
your browser ────────────► signage tool  :8090/signage/admin    (the content area, password protected)
SDI ─► USB capture box ─► signage tool (ffmpeg) ─► screens      (live video, only while shown)
encoder stream (rtsp/srt/…) ─┘
NWS / CAP feeds ◄────────── signage tool                         (read while alerts are on)
alerting system ─ webhook ► signage tool                         (pushed alerts)
calendar feeds (iCal) ◄──── signage tool                         (read every 15 minutes)
JSON data sources ◄──────── signage tool                         (read only while a screen shows a data tile)
NOAA radar, NWS, SPC ◄───── signage tool                         (read only while a screen shows radar/outlooks)
dashboards, web pages ◄──── screens (web page layers, iframes)   (loaded by the screen's own browser)
```

## 1. Install and run
1. Install **Node.js 18 or newer** (LTS) from https://nodejs.org. No other packages are needed.
2. Copy this folder to the computer that will run it.
3. Start it:
   - Windows: double-click `start-windows.bat`. To start it at boot, add a shortcut to it in `shell:startup`.
   - Mac: double-click `start-mac.command`. To start it at login, add it under System Settings → General → Login Items.
   - Or run `node server.js` (`--port=8091` for another port, `--config=other.json` for another settings file).
   The launchers restart the tool if it stops.
4. Open `http://<this computer's IP>:8090/signage/admin`. The first visit creates the content area's password
   (at least 6 characters).
5. On each screen, open `http://<this computer's IP>:8090/signage` (or a playlist's link, see section 3) in a
   full-screen / kiosk browser.

Settings are in `config.json` next to `server.js` (port, ffmpeg location, hashed password; made on the first run,
see `config.example.json`). Content, pictures, videos, pushed alerts and webhook secrets are in `data/`. Neither is
in git (see `.gitignore`): back up `config.json` and `data/` to move the tool to another computer.

## 2. Content and scheduling
`http://<this computer's IP>:8090/signage/admin`
  - **Slides:** designed slide, picture, video, web page (or published Google Slides), announcement (heading +
    text, colors), calendar events, clock, **live video** or **countdown** (see section 6). Each slide can have
    its own length, days of the week, a time window (e.g. 07:00–19:00, overnight windows work too), and first/last
    dates. Videos play to the end unless a length is set. With no slide scheduled, screens show the clock.
  - **Designed slides** (*+ Designed slide…*): a 1920×1080 canvas.
    - Start from a template (countdown over a picture or a video, welcome + live video, announcement with a
      picture, coming up, live video with a lower third, big statement, clock and calendar, scan me (QR code), or
      blank; and for office status screens: quad view, one large + three small, three pages + live video, status
      numbers; see section 4), then **Open the designer**. Template words and pictures are placeholders to replace.
    - **Background:** a color, gradient, picture (optionally with a slow zoom), video or the live video, with
      *Darken* and a *Tint* so text on top stays readable.
    - **Layers on top**, in any order: text, countdown (to a date and time set on the layer), clock, picture,
      video, live video, calendar events, **QR codes** (a link or text, for phones to scan; dark on light scans
      best, about 300 px or more on a TV), shapes (panels, bars, frosted glass), **web pages** and **data tiles**
      (section 4).
      Each has a font (Inter, Montserrat, Oswald, Playfair Display, or the system font; bundled, so the screens
      need no internet), size, weight, color, alignment, a box (background, gradient, rounded corners, border,
      shadow, blur), and an entrance animation (fade, rise, zoom, slide in) with a delay.
    - In the designer: click a layer, drag to move, drag a corner to resize (Shift keeps the shape), arrows to
      nudge (Shift: 10 px); it snaps to the edges, the center and other layers. The layer list sets the order (↑ ↓),
      hides, duplicates and deletes. Undo/redo (Ctrl+Z / Ctrl+Shift+Z), Delete, Ctrl+D. *▶ Play* shows the
      animations. What the designer shows is what the screens show (the same drawing code).
    - The bottom bar is hidden on a designed slide unless the slide asks for it. Emergency alerts always cover
      every layer, and a full-screen alert mutes its live video.
  - **Pictures and videos:** drag files in (PNG, JPG, GIF, WebP, MP4, MOV, WebM; up to 2 GB each). They are kept
    in the tool's `data/` folder (not in git).
  - **Calendars:** paste an iCal (.ics) address and press Test.
    - Google Calendar: calendar settings → *Integrate calendar* → *Secret address in iCal format*
      (or the public address for a public calendar).
    - Outlook / Microsoft 365: Settings → Calendar → Shared calendars → *Publish a calendar* → the ICS link.
    The addresses stay on the server; screens only get the event names and times. Feeds are read every 15 minutes.
  - **Display:** default slide length, fade or cut, whether the bottom bar (clock and the next calendar event) shows,
    and how many days of calendar events to show.

## 3. Screens and playlists
- **One set of slides everywhere:** open `http://<this computer's IP>:8090/signage` on every screen.
- **Different slides on different screens:** content area → *Screens and playlists*: add a playlist for each kind
  of screen (e.g. *Dispatch floor*, *Break room*, *Training room*). Each gets a link, e.g.
  `…/signage?p=dispatch-floor`, to open on those screens. In each slide, *Show on* chooses its playlists
  (*All screens* by default). A screen without a playlist link (`/signage`) shows every slide; so does a link to a
  playlist that was removed.
- The player may be shown inside another page (an iframe); the content area may not. If that page is served over
  https, give the tool an https address too (browsers won't show an http page inside an https one).

## 4. Office status screens: web pages and data tiles
One screen (e.g. the director's office, on its own playlist `…/signage?p=director-office`) can show several
dashboards at once, or rotate through them, with headline numbers beside them. Emergency alerts still cover
everything.

- **Templates** (*+ Designed slide…*), each with an optional clock and status strip across the top (the
  *Office views* box in the template picker):
  - *Quad view*: four web pages of 960×540 (a little shorter with the strip).
  - *One large + three small*: a large page on the left (zoomed to 67%) and three small ones on the right.
  - *Three pages + live video*: like the quad view, with the live video in the fourth quarter.
  - *Status numbers*: four data tiles above two web pages.
- **Web page layer:** an iframe in its own box, with a position and size like any other layer.
  - *Page of a set size, scaled to fit* (or *filling the box*): the page is laid out at the set width × height
    (e.g. 1920×1080, as on a full screen) and scaled into the box, so a full-size dashboard becomes a quarter-screen
    tile. The templates set the page to the box's shape, 1920 wide, so it fills the box with no bars.
  - *The box's size, zoomed*: the page gets the box's size; zoom below 100% to show more of it.
  - *Reload every N minutes* (0 = never), for pages that don't refresh themselves.
  - It uses the web page slide's embed settings (`allow="autoplay; fullscreen"`, no referrer) plus a sandbox that
    stops the page from taking over the screen (no navigating the screen away, no pop-ups). It is clipped to its box,
    and full-screen alerts cover it.
  - The address must be `https://` or `http://`, without a user name, password, token or key in it (the content area
    refuses those: every screen would get them). Use a page that needs no sign-in, or its display/kiosk link.
  - The page must allow being shown in a frame: sites that send `X-Frame-Options: DENY`/`SAMEORIGIN` or a
    `Content-Security-Policy` with `frame-ancestors` that doesn't list the signage tool stay blank. An https
    signage page can't show http pages (and the other way round is fine).
  - In the designer a web page layer is a placeholder (so moving it doesn't reload the page); the screens and the
    designer's *▶ Play* load it.
- **Data sources** (content area → *Data sources*): JSON addresses with headline numbers.
  - Each has an address, how often to read it (5 seconds to an hour), *stale after* (minutes), an optional path to
    the data's own time stamp (e.g. `updated`: stale when that is too old too, e.g. when a feed into the source
    stops), and an optional token sent in a header (`Authorization: Bearer …` by default, or another header such as
    `X-Api-Key`). *Test* reads it and lists every path a tile can show.
  - The tool reads a source only while a screen shows a tile that uses it (it stops within a minute after), at its
    own pace however many screens show it.
  - Addresses and tokens stay on the server, in `data/content.json` (not in git). Tokens are never sent to screens
    or back to the content area: a saved token shows as “saved”; leave the box empty to keep it.
- **Data tile layer:** one value from a source, with a label.
  - *Value*: a path in the JSON: names with dots, numbers for list items (`-1` is the last), e.g. `active.law`,
    `months.-1.pct15`. A list's path shows how many items it has.
  - *Shown as*: number, duration (seconds: `7.4 s`, `2:05`), percent (0–100 or 0–1), or text; decimals and a unit.
  - *Amber at* / *Red at* thresholds (*lower is worse* for things like % answered in time).
  - An optional short list (e.g. the latest calls) with the fields to show as columns and at most 12 rows (give the
    tile room for them: about 40 px per row at the default size).
  - *STALE* (and a dimmed value) when the source hasn't been read successfully in its stale time, or its own time
    stamp is too old; *NO DATA* when it was never read.
  - Screens get only the values the slide's tiles pick out, every 15 seconds while the slide is on screen.

## 5. Weather radar and severe weather outlooks
A replacement for a weather wall: radar loops for the nation, the region, the state and the local area, with
warnings outlined, and the Storm Prediction Center's outlook maps. Built for a wall: nothing pans or zooms, and every
picture is made for the layer's exact box.

- **Templates:** *Weather wall* (United States, Tennessee and local radar, and the Day 1 outlook) and *Radar:
  national, regional, state, local*, each with the status strip.
- **Weather radar layer:**
  - *Area*: United States, Southeast (regional), Tennessee (state), Local (100 miles around Anderson County), or
    *Custom* (a center latitude/longitude and a width in miles). The area always shows whole; a box of another shape
    shows more around it. Counties and interstates show on the closer areas; Anderson County is outlined.
  - *Loop*: latest only, 30 minutes, 1, 1½, 2 or 3 hours (up to 12 frames); *frame time* in ms (the newest frame
    stays up four times as long, marked *LATEST*).
  - *Warnings and watches* from the NWS (read once a minute): tornado (flashing outline), extreme wind, severe
    thunderstorm, flash flood and snow squall warnings as their polygons; tornado and severe thunderstorm watches as
    their counties (dashed). The legend lists what's in view, the color scale and the radar's source.
  - *Pin where the center is* (on by default): a map pin with a pulsing ring and a label on the center's location.
    Set the location once under **Display** (latitude, longitude, label; blank latitude = no pin). Pasting a
    "36.1035, -84.1320" pair from a map into the latitude box fills both.
- **Severe outlook layer:** SPC Day 1 and Day 2 (categorical, tornado, hail, wind), Day 3 (categorical,
  probability) and Days 4–8, read every 10 minutes.
- **Mission critical:** the radar comes from NOAA, with three backups, tried in order when one doesn't answer or
  sends something that isn't a picture (a source that fails rests for 2 minutes):
  1. NOAA nowCOAST (`nowcoast.noaa.gov`), the MRMS-based national mosaic, about every 4 minutes;
  2. NOAA NCEP (`opengeo.ncep.noaa.gov`), the quality-controlled base reflectivity, about every 2 minutes;
  3. NWS map services (`mapservices.weather.noaa.gov`);
  4. Iowa State's NEXRAD mosaic (`mesonet.agron.iastate.edu`), every 5 minutes, unfiltered (some clutter).

  The source shows in the corner (*backup* when it isn't the first). A source whose newest picture is over 20
  minutes old is skipped. When the newest radar picture is over 10 minutes old the layer says so in a red banner
  (*RADAR 14 MIN OLD*); when no source answers, the last loop stays up, still with the banner, or *RADAR
  UNAVAILABLE* if there is none. *WARNINGS NOT UPDATING* shows when the NWS can't be read for 10 minutes.
- **What's read:** only while a screen shows a slide with radar or an outlook (the screens ask every minute; the
  tool reads NOAA at most once a minute per source and keeps the pictures, so ten screens cost the same as one). The
  signage computer must reach `nowcoast.noaa.gov`, `opengeo.ncep.noaa.gov`, `mapservices.weather.noaa.gov`,
  `mesonet.agron.iastate.edu`, `api.weather.gov` and `www.spc.noaa.gov` (https). The screens only talk to the tool.
- **The map** (states, counties, interstates) is `weather-map.json`, made from the U.S. Census Bureau's 2024
  cartographic boundary and road files (public domain) by `tools/make-weather-map.py`; the towns are in `weather.js`.
- `GET /api/signage/admin/weather-status` (signed in) shows each source's newest picture, its last error and
  whether it's resting.

## 6. Live video and countdowns
Content area → **Live video and countdowns**.

**Live video** (a news channel, a camera, an EOC briefing) comes into this computer and goes to every screen as
one shared stream, **under a second behind** (about 0.3 s in testing, plus the capture box). It only runs while a
screen shows it. Screens play it with Media Source Extensions (current Chrome, Edge, Firefox, Safari, iPadOS/iOS
17.1+ and most smart-TV browsers); a browser without them gets HLS instead, a few seconds behind, made from the
same stream only while such a screen asks.
1. **Install ffmpeg** (free): Windows `winget install ffmpeg`; Mac: Homebrew from https://brew.sh, then
   `brew install ffmpeg`. If it isn't found, put its location (e.g. `C:\ffmpeg\bin\ffmpeg.exe`) under
   *This signage tool* → *ffmpeg program*.
2. **The feed:**
   - *Capture device on this computer*: connect the SDI (or HDMI) to a USB capture box (Blackmagic, Magewell,
     AJA, Elgato and similar UVC devices), press **Find devices**, and choose its video and audio devices.
     Interlaced SDI (1080i) is de-interlaced.
   - *Stream from an encoder*: an `rtsp://`, `srt://`, `rtmp://`, `udp://` or `https://….m3u8` address.
3. **Quality:** 480p, 720p (default, about 3 Mbit/s) or 1080p (about 5.5 Mbit/s): one stream, shared by all screens.
4. **Save**, then **Preview**: you should see the feed within about 10 seconds. The message says why if not
   (e.g. the device is busy in another program, or ffmpeg isn't found). If the device turns down ffmpeg's default
   frame rate or size (common on Macs, e.g. 29.97 vs 30 fps), the tool picks a mode the device lists by itself.
   If the preview stays black, press **Check the picture**: it shows a frame from the stream the tool is sending.
   Black there means the device sends black (camera permission on a Mac, or no SDI signal); a good picture there
   means the browser isn't playing it (the status line shows the player's state).
   - **Mac:** the first time, macOS has to allow camera (and microphone) access for the app that starts the tool:
     System Settings → Privacy & Security → Camera / Microphone → turn on Terminal (or that app), then restart
     the tool.
5. **Where it shows:**
   - a **Live video** slide: the whole screen, for its length or its scheduled time window. On its own in a
     playlist, it stays on screen for as long as it's scheduled;
   - a live video layer or background in a **designed slide**;
   - the **box in a corner** over the slides: never or always; corner and size.
6. **Sound:** off by default. Browsers only play sound by themselves when allowed: in Chrome or Edge in kiosk
   mode, start the browser with `--autoplay-policy=no-user-gesture-required`. Without that it plays muted.
   An emergency alert that fills the screen mutes it; the sound comes back when the alert ends.
7. **Preview** in the content area is the screens' own player, and says how much it has buffered behind live
   (normally under a second) and whether it plays low latency or the HLS fallback.

**Countdowns** count down to a date and time you set (e.g. a system go-live, a training start, Telecommunicators
Week), using each screen's own clock corrected to this computer's time. Past a day they show days too
(`3d 04:05:06`). At zero they show the text set for that (default *Now*). Three kinds:
- a **Countdown** slide: the whole screen, with a heading, the date and time, and what to show at zero. Give the
  slide a last day so it stops showing afterwards;
- a **countdown layer** in a designed slide, with its own date and time;
- a **countdown in a corner** over the slides: on or off, its date and time, a label, and how many minutes before
  the time it appears. It only shows while it's counting down.

## 7. Emergency alerts
In the content area, *Emergency alerts* → On, then add sources:

- *National Weather Service* (free, no key): a state (`TN`), county/zone codes (`TNC001`, `TNZ062`, from
  alerts.weather.gov), or a `latitude,longitude`.
- *Other CAP feed*: any CAP 1.2 address (county EMA, IPAWS public feed, ATOM or GeoJSON). For statewide or national
  feeds, *Only areas containing* keeps alerts whose area or SAME/FIPS code matches (e.g. `Anderson, 047001`).
- Choose the lowest level to show, and which alerts fill the whole screen (default: severe or extreme happening
  now, i.e. warnings); you can also list events that always fill the screen, and events never to show.
  Everything else runs in a strip along the top. Cancelled, expired, test and exercise messages are left out.
- *Webhook*: for alerting systems that only **push** (a mass-notification or alerting platform with a "webhook"
  or "CAP endpoint" setting) instead of publishing a feed. Add *Webhook*, Save, and copy the address it shows
  (`…/api/signage/cap-webhook/<secret>`) into the platform's webhook setting. Choose **CAP** as the format if the
  platform offers it; its own JSON or form fields work too (title / message / severity / location and similar
  names are found automatically; *Its own JSON fields* maps any others, e.g.
  `event=alert.type, description=alert.body`). Instead of the secret in the address, the platform may send it
  as an `X-Webhook-Token` or `Authorization: Bearer` header to `…/api/signage/cap-webhook`.
  - An **all clear** or cancel message takes the alert down (a CAP Cancel, or the platform's own message
    saying cancel / all clear / ended / resolved). Otherwise it shows until it expires, or for *Show an alert with
    no end time for* (60 minutes by default). *Take down what it sent* clears it by hand.
  - A message with no level counts as *No level given* (Severe by default, which fills the screen).
  - Test and drill messages are left out unless *Test and drill messages → Show, marked TEST*: turn that on
    while setting up, send a test from the platform, and press *Check* (or watch *Right now*).
  - Pushed alerts are kept in `data/pushed-alerts.json`, so a restart doesn't lose one mid-emergency.
  - *New secret* changes the address (the old one stops working); give the platform the new one.
  - *Only these alert types* limits what this webhook shows. Use it whenever the platform has alerts that must
    not appear on a screen (e.g. silent or internal alerts): a webhook doesn't say whether an alert is silent.
  - **If the platform is outside the network, it has to be able to reach this computer.** Don't port-forward
    8090: that would put the whole content area on the internet. Open only the webhook path, over https, for
    example:
    - **Cloudflare Tunnel:** in Cloudflare Zero Trust → Networks → Tunnels → a tunnel → *Public hostnames*, add a
      hostname (e.g. `signage-alerts.<domain>`) with **Path** `^/api/signage/cap-webhook/` and **Service**
      `http://<this computer's IP>:8090`. Give this computer a reserved IP address. Put
      `https://signage-alerts.<domain>` in *This signage tool's public address for webhooks*.
    - **Tailscale Funnel:** turn on Funnel for the tailnet in the Tailscale admin console, then on this computer run
      `tailscale funnel --bg --set-path /api/signage/cap-webhook http://127.0.0.1:8090/api/signage/cap-webhook`
      and put `https://<computer-name>.<tailnet>.ts.net` in *This signage tool's public address for webhooks*.
    Then open the webhook address in a browser from a phone off the network: it should say
    "Signage alert webhook". Any other address on that hostname should not reach the signage tool.
    Follow your agency's network security policies before exposing anything.
- *Test: strip* / *Test: whole screen* puts a clearly marked test on every signage screen for 2 minutes.
- Screens check every 15 seconds. A full-screen alert covers every slide and layer, designed slides and live video
  included, and mutes the live video. Feed addresses and webhook secrets stay on the server; screens only get the
  alert text.

## 8. Light on the computer
Screens ask for the slide list once a minute and alerts every 15 seconds; pictures and videos are plain files.
Nothing is fetched when no calendars or alert feeds are added, data sources only while a screen shows a data
tile, and weather only while a screen shows radar or an outlook (a few MB of pictures kept in memory). ffmpeg (live video) runs only while a screen shows
the live video. `GET /health` answers `{"ok":true}` for monitoring.

## Testing
```bash
node test/run.js
```
Runs the tool on a spare port against temporary data and checks sign-in, content and its cleaning, playlists,
countdowns, designed slides, the live video stream (with ffmpeg's test pattern in place of a capture box, if
ffmpeg is installed), the alert webhooks (CAP, the platform's own JSON, form fields, all clears, drills,
restarts), web page and data tile layers (cleaning and limits), data sources against a stand-in JSON server
(values, lists, tokens kept on the server and never sent to screens, staleness, no reading while no screen shows a
tile), and weather against a stand-in NOAA (the area math, frames, warnings and watches placed on the map, the
outlook, failover to the next source on an error page, staleness, every source down). With Playwright installed it also opens the player and the content area in Chromium: a design fills the
screen, a countdown layer counts down, a quad view lays out four pages, a full-screen alert covers every layer and
all four pages, data tiles show their values, colors and “stale”, a radar layer loads its map and frames, plays
the loop and outlines the warnings, and the pages run without script errors.

## Third-party files
`public/vendor/` holds hls.js, qrcode-generator and four fonts, with their licenses (see `public/vendor/README.txt`).
`weather-map.json` is made from U.S. Census Bureau TIGER/Line cartographic boundary and primary road files (public
domain); radar, warnings and outlooks are NOAA/NWS products (public domain), read at run time, not stored in the repository.
