# Signage tool

Digital signage and emergency alerts for information screens: pictures, videos, announcements, web pages,
upcoming calendar events, a clock with the next service and rehearsal times, and emergency alerts (National
Weather Service, any CAP feed, or alerting platforms that push webhooks, such as Emergent), plus live video (an
SDI feed through a USB capture box) and countdowns to the service or to ProPresenter timers.

It's its own program, separate from the production dashboard. It can run on the dashboard's computer or another
one. The dashboard (optional) shows its player on its pages during off-hours and gives it the next service times.

```
signage TVs ───────────────► signage tool  :8090/signage          (always signage)
dashboard TVs ─ off-hours ─► signage tool  :8090/signage          (in a frame over the dashboard page)
signage tool ── every minute ─► production dashboard /api/dashboard/plan-times   (next service times)
signage tool ── for countdowns ─► production dashboard /api/dashboard/pp-timers  (ProPresenter timers)
SDI ─► USB capture box ─► signage tool (ffmpeg) ─► TVs        (live video, only while shown)
alert feeds / webhooks ────► signage tool
```

## 1. Install and run
1. Install **Node.js 18 or newer** (LTS) from https://nodejs.org. No other packages are needed.
2. Copy this `signage-tool` folder to the computer that will run it (or leave it inside the dashboard's folder).
3. Start it:
   - Windows: double-click `start-windows.bat`. To start it at boot, add a shortcut to it in `shell:startup`.
   - Mac: double-click `start-mac.command`. To start it at login, add it under System Settings → General → Login Items.
   - Or run `node server.js` (`--port=8091` for another port).
4. Open `http://<this computer's IP>:8090/signage/admin`. The first visit creates the content area's password
   (its own, not the dashboard's).
5. Under **This signage tool**, enter the **production dashboard address** (e.g. `http://192.168.1.10:8080`) and press
   Test. This only gives the bottom bar the next service and rehearsal times; leave it empty without a dashboard.
6. In the dashboard: Settings → Pages → *Off-hours signage* → **Signage tool address**:
   `http://<this computer's IP>:8090` (an address the TVs can open, not localhost), then turn it on per page.

Settings are in `config.json` next to `server.js` (port, dashboard address, hashed password; made on the first run,
see `config.example.json`). Content, pictures, videos and webhook secrets are in `data/`. Neither is in git: back up
`config.json` and `data/` to move the tool to another computer.

**Moving from the built-in signage** (dashboards before the split kept it in their `signage/` folder): start this
tool once from the `signage-tool` folder inside the dashboard's folder and it copies `../signage` into `data/` (the
old folder is left as it was). On another computer, copy the dashboard's `signage/` folder's contents into `data/`
before the first start. Then set the password, and the Signage tool address in the dashboard. Old addresses keep
working: the dashboard sends `/signage` and `/signage/admin` on to the tool.

## 2. Content and scheduling
`http://<this computer's IP>:8090/signage/admin`
  - **Slides:** picture, video, announcement (heading + text, colors), web page, calendar list,
    "clock + next services", **live video** or **countdown** (see section 4). Each slide can have its own length,
    days of the week, a time window (e.g. 07:00–21:00), first/last dates, and **Show: only while a service is on /
    only when no service is on** (from the plan times). Videos play to the end unless a length is set.
  - **Designed slides** (*+ Designed slide…*): a 1920×1080 canvas, laid out like a commercial signage platform.
    - Start from a template (countdown over a picture or a video, welcome + live video, announcement with a
      picture, coming up, live video with a lower third, big statement, clock and service times, or blank), then
      **Open the designer**.
    - **Background:** a color, gradient, picture (optionally with a slow zoom), video or the live video, with
      *Darken* and a *Tint* so text on top stays readable.
    - **Layers on top**, in any order: text, countdown (to the next service or a ProPresenter timer), clock,
      picture, video, live video, calendar events, service times, **QR codes** (a link or text, for phones to scan;
      dark on light scans best, about 300 px or more on a TV), and shapes (panels, bars, frosted glass).
      Each has a font (Inter, Montserrat, Oswald, Playfair Display, or the system font; bundled, so the TVs need no
      internet), size, weight, color, alignment, a box (background, gradient, rounded corners, border, shadow,
      blur), and an entrance animation (fade, rise, zoom, slide in) with a delay.
    - In the designer: click a layer, drag to move, drag a corner to resize (Shift keeps the shape), arrows to
      nudge (Shift: 10 px); it snaps to the edges, the center and other layers. The layer list sets the order (↑ ↓),
      hides, duplicates and deletes. Undo/redo (Ctrl+Z / Ctrl+Shift+Z), Delete, Ctrl+D. *▶ Play* shows the
      animations. What the designer shows is what the screens show (the same drawing code).
    - Templates include *Scan me (QR code)*.
    - The bottom bar is hidden on a designed slide unless the slide asks for it; emergency alerts always cover
      every layer, and a full-screen alert mutes its live video.
  - **Pictures and videos:** drag files in (PNG, JPG, GIF, WebP, MP4, WebM; up to 2 GB each). They are kept
    in the tool's `data/` folder (not in git).
  - **Calendars:** paste an iCal (.ics) address and press Test.
    - Google Calendar: calendar settings → *Integrate calendar* → *Secret address in iCal format*
      (or the public address for a public calendar).
    - Planning Center Calendar: *Feeds* / subscribe → copy the iCal link.
    The addresses stay on the server; TVs only get the event names and times. Feeds are read every 15 minutes.
  - **Display:** default slide length, fade or cut, what the bottom bar shows, and how long a service without an
    end time in Planning Center lasts (for "while a service is on"; default 75 minutes).

## 3. Screens
- **A dedicated signage TV:** open `http://<this computer's IP>:8090/signage` (always signage).
- **Different slides on different screens:** content area → *Screens and playlists*: add a playlist for each kind
  of screen (Lobby, Green room, Kids' wing…). Each gets a link, e.g. `…/signage?p=lobby`, to open on those TVs.
  In each slide, *Show on* chooses its playlists (*All screens* by default). A screen without a playlist link
  (`/signage`) shows every slide; so does a link to a playlist that was removed.
- **Dashboard pages:** the dashboard's Settings → Pages → a page → *Off-hours signage*, and how many hours before a
  service it gives the screen back (default 12); *Signage playlist* picks a playlist for that page (e.g. `lobby`). It also stays off while Services Live is running. To test a page,
  add `?signage=1` to its address (`?signage=0` turns it off).
- If the dashboard pages are opened over https, give the tool an https address too (browsers won't show an http
  page inside an https one).

## 4. Live video and countdowns (e.g. a lobby TV)
A lobby screen can rotate announcements with a countdown before the service, then switch to the service video by
itself when it starts. Content area → **Live video and countdowns**.

**Live video** comes into this computer and goes to every screen as one shared stream, **under a second behind**
(about 0.3 s in testing, plus the capture box). It only runs while a screen shows it. Screens play it with Media
Source Extensions (current Chrome, Edge, Firefox, Safari, iPadOS/iOS 17.1+ and most smart-TV browsers); a browser
without them gets HLS instead, a few seconds behind, made from the same stream only while such a screen asks.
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
     the tool. If the capture box only works at the source's own rate, set the SDI source to a steady format.
5. **Where it shows:**
   - a **Live video** slide: the whole screen. Give it *Show: only while a service is on* (the default) and slides
     with *only when no service is on*, and the screen switches at the service time by itself. On its own, it
     stays on screen for as long as it's scheduled.
   - the **box in a corner** over the slides: never / always / only during or outside services; corner and size.
6. **Sound:** off by default. Browsers only play sound by themselves when allowed: in Chrome or Edge in kiosk
   mode, start the browser with `--autoplay-policy=no-user-gesture-required`. Without that it plays muted.
   An emergency alert that fills the screen mutes it; the sound comes back when the alert ends.
7. **Preview** in the content area is the screens' own player, and says how much it has buffered behind live
   (normally under a second) and whether it plays low latency or the HLS fallback.

**Countdowns**, to the next service time (Planning Center) or to a **ProPresenter timer** (e.g. the
"Service Countdown" timer the media team runs; the tool reads ProPresenter's timers through the production
dashboard, so set its address under *This signage tool*):
- a **Countdown** slide: the whole screen, with a heading and what to show at zero ("Starting now");
- a **countdown in a corner** over the slides: only while it's counting down, and for the next service only
  within the minutes set (default 60).

## 5. Emergency alerts
In the content area, *Emergency alerts* → On, then add sources:

- *National Weather Service* (free, no key): a state (`TN`), county/zone codes (`TNC001`, `TNZ062`, from
  alerts.weather.gov), or the building's `latitude,longitude`.
- *Other CAP feed*: any CAP 1.2 address (county EMA, IPAWS public feed, ATOM or GeoJSON). For statewide or national
  feeds, *Only areas containing* keeps alerts whose area or SAME/FIPS code matches (e.g. `Anderson, 047001`).
- Choose the lowest level to show, and which alerts fill the whole screen (default: severe or extreme happening
  now, i.e. warnings); you can also list events that always fill the screen, and events never to show.
  Everything else runs in a strip along the top. Cancelled, expired, test and exercise messages are left out.
- *Webhook*: for alerting systems that only **push** (a school or district mass-notification platform with a
  "webhook" or "CAP endpoint" setting) instead of publishing a feed. Add *Webhook*, Save, and copy the address
  it shows (`…/api/signage/cap-webhook/<secret>`) into the platform's webhook setting. Choose **CAP** as the
  format if the platform offers it; its own JSON or form fields work too (title / message / severity / location
  and similar names are found automatically; *Its own JSON fields* maps any others, e.g.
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
  - *Only these alert types* limits what this webhook shows. Use it whenever the platform has silent alerts:
    a webhook doesn't say whether an alert is silent, and a silent alert must never appear on a public screen.
  - **The platform has to be able to reach this computer from the internet.** Don't port-forward 8090: that
    would put the whole content area on the internet. Open only the webhook path, over https:
    - **A Cloudflare Tunnel you already have** (e.g. the one the paging bridge uses for Emergent): the tunnel
    can send to any computer on the network, not just the one it runs on. In Cloudflare Zero Trust →
    Networks → Tunnels → that tunnel → *Public hostnames*, add a hostname (e.g. `signage-alerts.<domain>`)
    with **Path** `^/api/signage/cap-webhook/` and **Service** `http://<this computer's IP>:8090`. Give this
    computer a reserved IP address. If a WAF / custom rule only lets webhook POSTs through, add this path to it.
    Put `https://signage-alerts.<domain>` in *This signage tool's public address*.
    - Tailscale Funnel: turn on Funnel for the tailnet in the Tailscale admin console, then on this computer run
    `tailscale funnel --bg --set-path /api/signage/cap-webhook http://127.0.0.1:8090/api/signage/cap-webhook`
    and put `https://<computer-name>.<tailnet>.ts.net` in *This signage tool's public address*.
    Then open the webhook address in a browser from a phone off the network: it should say
    "Signage alert webhook". Any other address on that hostname should not reach the signage tool.
- **Emergent (E3)**: both of its webhook formats are understood. Add a second webhook in Emergent's *Webhook*
  Power-Up next to any existing one (e.g. the paging bridge's), with:
  - the URL: the webhook address from the content area;
  - format **E3 Standard** (or CAP Standard: both work);
  - **Notify on alert** and **Notify on end** both on. The alert stays on screen until Emergent says it has
    ended (24 hours at most; *Take down what it sent* clears it sooner). A type change replaces it, and late
    or repeated webhooks are ignored;
  - *Groups & alerts*: only the alert types meant for everyone to see, never silent ones. Also list those
    types in *Only these alert types*;
  - the username / password / extra header fields can stay empty: the secret is in the address (filling them
    in does no harm).
  Emergent's messages carry the alert type and group but no text or level: the screen shows the type (e.g.
  *Lockdown*) and the group as the area, at *No level given* (Severe fills the screen). Drills show only with
  *Test and drill messages → Show, marked TEST*.
- *Test: strip* / *Test: whole screen* puts a clearly marked test on every signage screen for 2 minutes.
- Screens check every 15 seconds. Alerts appear on `/signage` and on dashboard pages while they're showing
  signage (not over the production dashboard during a service). The feed addresses and webhook secrets stay on the server.

**School safety format (SRP):** for schools and organizations that have adopted the Standard Response Protocol of
the "I Love U Guys" Foundation, like Rise Vision's SRP templates. With *SRP format* on, an alert whose event,
headline, instructions or description names **Hold**, **Secure** (or *Lockout*), **Lockdown**, **Evacuate** or
**Shelter** fills the screen in that action's format: its color, the Foundation's icon for it, the action and its
directive, then the alert's own words, the area and the time. Checked in that order of fields; in a field, the
action named first. Text shrinks to fit rather than overlap.
- Only sources with *SRP format* checked: on by default for webhooks (e.g. Emergent), off for the National Weather
  Service and other feeds (a wind advisory saying "secure loose objects" is not a Secure).
- The five SRP icons are included (`public/srp/`, unmodified, from https://iloveuguys.org/Logos-and-Icons.html),
  with the Foundation's colors as defaults. They're the Foundation's trademarked materials, used under its terms of
  use (`public/srp/NOTICE.txt`): free for schools, districts, departments, agencies and organizations; not re-sold;
  **core actions and directives not modified**. So the directives are shown word for word and can't be edited:
  Hold "In Your Room or Area. Clear the Halls", Secure "Get Inside. Lock Outside Doors", Lockdown "Locks, Lights,
  Out of Sight", Evacuate "To the Announced Location", Shelter "Stating Hazard and Safety Strategy". Evacuate and
  Shelter can add a *local details* line (the localization the terms allow), e.g. "Tornado: interior hallways".
  Each action can use another picture or no icon instead; its color can be changed.
- *Test* next to each action shows a clearly marked test in that format on every screen for a minute.
- Emergent: its alert types become the event (e.g. *Lockdown*), so SRP alert types match by name.
- Organizations can document their SRP use with the Foundation (MOU, Notice of Use or Notice of Intent):
  https://bold.iloveuguys.org/

## 6. Light on the computer
The TVs ask for the slide list once a minute and alerts every 15 seconds; pictures and videos are plain files.
Nothing is fetched when no calendars or alert feeds are added. ffmpeg (live video) runs only while a screen shows
the live video, and ProPresenter timers are only read while a screen shows a countdown to one. `GET /health` answers `{"ok":true}` for monitoring.

## Testing
```bash
node test/run.js
```
Runs the tool on a spare port against temporary data and checks sign-in, content, the player's data, the dashboard
service times and ProPresenter timers, service-aware scheduling, the live video stream (with ffmpeg's test pattern
in place of a capture box, if ffmpeg is installed), and the alert webhooks (CAP, Emergent, the platform's own
JSON, all clears, drills, restarts).
