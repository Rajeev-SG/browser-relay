"""Build the page from data.json.  uv run python build.py [--readme-chart PATH] [--commands-chart PATH] [--og PATH]

"total" is the original 1.5.4 against this version; "step" is our previous build
against this version. They are separate measurements: never multiply them.
--og writes the source of the social preview image (screenshot it at 1200x630
into og.png).
"""
import base64
import json
import pathlib
import sys
from html import escape

HERE = pathlib.Path(__file__).parent
D = json.loads((HERE / "data.json").read_text(encoding="utf-8"))
FONT = base64.b64encode((HERE / "literata.woff2").read_bytes()).decode()
TOTAL = D["total"]
URL = "https://rajeev-sg.github.io/browser-relay/"
REPO = "https://github.com/Rajeev-SG/browser-relay"
UPSTREAM = "https://github.com/reliefeai/browser-relay"

FACE = f"@font-face{{font-family:Literata;src:url(data:font/woff2;base64,{FONT}) format('woff2');font-weight:200 900;font-display:swap}}"
ICON = ("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E"
        "%3Crect width='32' height='32' rx='8' fill='%232f6b4e'/%3E"
        "%3Cpath d='M8 9l7 7-7 7M17 9l7 7-7 7' fill='none' stroke='%23fbf6ee' stroke-width='3.2' "
        "stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")


TOP = int(max(max(b, a) for _, b, a in TOTAL["tasks"]) // 10 + 1) * 10
FASTER = f'{TOTAL["faster"]:.2f}×'


def chart():
    """One dot plot. Real text, so it stays readable on a phone."""
    out = ['<p class="key"><span><i class="b"></i>Original 1.5.4</span><span><i class="a"></i>This version</span></p>',
           '<figure><ul>']
    for name, b, a in TOTAL["tasks"]:
        left, right = sorted((a / TOP * 100, b / TOP * 100))
        out.append(
            f'<li><span class="t">{escape(name)}</span><span class="track">'
            f'<i class="line" style="left:{left:.1f}%;width:{right - left:.1f}%"></i>'
            f'<i class="b" style="left:{b / TOP * 100:.1f}%"></i><i class="a" style="left:{a / TOP * 100:.1f}%"></i></span>'
            f'<span class="v"><span class="sr">before </span>{b:.1f}<span class="sr">, after </span> <strong>{a:.1f}</strong> s</span></li>')
    out.append("</ul></figure>")
    return "".join(out)


def commands_chart():
    """Two bars per command, each pair scaled to the original's own time."""
    out = ['<p class="key"><span><i class="o"></i>Original 1.5.4</span><span><i class="n"></i>This version</span></p>',
           '<figure class="cmd"><ul>']
    for name, b, a, bt, at in D["commands"]:
        top = max(a, b)
        out.append(
            f'<li><span class="t">{escape(name)}</span><span class="bars">'
            f'<i class="o" style="width:{b / top * 100:.1f}%"></i><i class="n" style="width:{a / top * 100:.1f}%"></i></span>'
            f'<span class="v"><span class="sr">before </span>{bt}<span class="sr">, after </span> <strong>{at}</strong> ms</span></li>')
    out.append("</ul></figure>")
    return "".join(out)


def commands_svg():
    """The same bars as an SVG for the README."""
    width, left, bar = 640, 270, 250
    out = ['<rect x="0" y="13" width="14" height="7" rx="3.5" fill="#a8967c"/><text x="20" y="21" class="m">Original 1.5.4</text>'
           '<rect x="150" y="13" width="14" height="7" rx="3.5" fill="#2f6b4e"/><text x="170" y="21" class="m">This version</text>'
           f'<text x="{width}" y="21" text-anchor="end" class="m">milliseconds</text>']
    y = 30
    for name, b, a, bt, at in D["commands"]:
        y += 36
        top = max(a, b)
        out.append(f'<text x="0" y="{y}">{escape(name)}</text>'
                   f'<rect x="{left}" y="{y - 12}" width="{max(b / top * bar, 3):.1f}" height="7" rx="3.5" fill="#a8967c"/>'
                   f'<rect x="{left}" y="{y - 2}" width="{max(a / top * bar, 3):.1f}" height="7" rx="3.5" fill="#2f6b4e"/>'
                   f'<text x="{width}" y="{y}" text-anchor="end" class="m">{bt} <tspan fill="#2f6b4e" font-weight="700" dx="8">{at}</tspan></text>')
    height = y + 20
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 0 {width + 32} {height}" width="{width + 32}" height="{height}" '
            'font-family="Georgia, serif" font-size="15">'
            f'<style>text{{fill:#2b251d}}.m{{fill:#675d50}}</style><rect x="-16" width="{width + 32}" height="{height}" rx="12" fill="#fffdf9"/>'
            + "".join(out) + "</svg>\n")


def step_rows():
    rows = []
    for m in D["step"]["models"]:
        before, after = sum(b for _, b, _ in m["tasks"]), sum(a for _, _, a in m["tasks"])
        rows.append(f'<tr><td>{escape(m["name"])}</td><td>{before:.0f} s</td><td>{after:.0f} s</td><td>{m["faster"]:.2f}×</td></tr>')
    return "".join(rows)


ops_rows = "".join(
    f"<tr><td>{escape(n)}</td><td>{b:g}</td><td>{a:g}</td></tr>" for n, b, a in D["operations"])

PAGE = r"""<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Browser Relay, tuned for speed: browser commands 3.7× faster on average</title>
<meta name="description" content="Browser commands run 3.7× faster on average than the original Browser Relay 1.5.4. The typical command is about 2× faster, and whole AI jobs finish @FASTER@ sooner.">
<link rel="canonical" href="@URL@">
<meta property="og:type" content="website"><meta property="og:url" content="@URL@">
<meta property="og:title" content="Browser commands run 3.7× faster on average">
<meta property="og:description" content="Than the original Browser Relay 1.5.4. The typical command is about 2× faster, and whole AI jobs finish @FASTER@ sooner.">
<meta property="og:image" content="@URL@og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="@ICON@">
<script>
window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}
(function(){var c=null;try{c=localStorage.getItem("hcu-consent")}catch(e){}
var off={ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied"};
gtag("consent","default",Object.assign({analytics_storage:c==="no"?"denied":"granted"},off));
if(!c)gtag("consent","default",Object.assign({analytics_storage:"denied",region:["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB","CH"]},off));
gtag("js",new Date());gtag("config","G-BJ7K4MNYX3",{allow_google_signals:false,allow_ad_personalization_signals:false})})();
</script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-BJ7K4MNYX3"></script>
<style>
@FACE@
:root{--paper:#fbf6ee;--shade:#f3ebdd;--card:#fffdf9;--ink:#2b251d;--mute:#675d50;--line:#e4d9c6;--moss:#2f6b4e;--sand:#a8967c}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--paper);color:var(--ink);font:18px/1.6 Literata,Georgia,serif;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
.w{max-width:1040px;margin:0 auto;padding:0 40px}
h1,h2,h3,p,ul,figure{margin:0;padding:0}ul{list-style:none}
h1,h2{text-wrap:balance;letter-spacing:-.02em;font-weight:600}
h2{font-size:36px;line-height:1.2;max-width:19em}h3{font-size:20px;line-height:1.35;font-weight:600}
p{text-wrap:pretty}a{color:inherit;text-decoration-thickness:1px;text-underline-offset:3px}
:focus-visible{outline:3px solid var(--moss);outline-offset:3px}
section{padding-top:104px}
.lead{color:var(--mute);max-width:36em;margin-top:14px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
nav{display:flex;justify-content:space-between;gap:16px;align-items:center;padding-top:26px;font-size:16px}
nav b{font-weight:600;display:flex;gap:10px;align-items:center}nav img{width:26px;height:26px}
.hero{display:grid;grid-template-columns:1.15fr 1fr;gap:64px;align-items:center;padding-top:72px}
h1{font-size:54px;line-height:1.1}
h1 em{font-style:normal;white-space:nowrap;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 12' preserveAspectRatio='none'%3E%3Cpath d='M3 9C52 3 128 2 197 6' fill='none' stroke='%232f6b4e' stroke-width='3.5' stroke-linecap='round'/%3E%3C/svg%3E") left bottom/100% .22em no-repeat;padding-bottom:.06em}
.hero .lead{font-size:20px}
.cta{display:flex;flex-wrap:wrap;gap:14px 26px;align-items:center;margin-top:34px}
.btn{background:var(--moss);color:#fff;text-decoration:none;border-radius:8px;padding:12px 24px;font-weight:600}.btn:hover{background:#255640}
.gain{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:34px 36px}
.big{font-size:64px;line-height:1.05;font-weight:600;letter-spacing:-.035em;color:var(--moss);font-variant-numeric:tabular-nums}
.big span{font-size:24px;letter-spacing:0;color:var(--ink);font-weight:500}
.context{margin-top:14px;color:var(--mute);font-size:15px}.say{font-size:19px;line-height:1.4}.also{margin-top:18px;padding-top:16px;border-top:1px solid var(--line);font-size:19px;line-height:1.5}
.bars{display:block}.bars i,.key i.o,.key i.n{display:block;height:7px;border-radius:4px;min-width:3px}.bars i+i{margin-top:4px}i.o{background:var(--sand)}i.n{background:var(--moss)}.key i.o,.key i.n{display:inline-block;width:14px}
.key{display:flex;flex-wrap:wrap;gap:6px 24px;margin-top:28px;font-size:16px;color:var(--mute)}
.key i,.track i.a,.track i.b{display:inline-block;width:13px;height:13px;border-radius:50%}
.key i{margin-right:8px;vertical-align:-1px}
i.a{background:var(--moss)}i.b{background:var(--card);border:2.5px solid var(--sand)}
figure{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:8px 26px;margin-top:16px;min-width:0}
figure li{display:grid;grid-template-columns:17em 1fr auto;gap:2px 20px;align-items:center;padding:14px 0;border-top:1px solid var(--line);font-size:16px}figure li:first-child{border-top:0}
.t{line-height:1.35}
.track{position:relative;height:18px;align-self:center;margin:0 7px}
.track:before{content:"";position:absolute;left:-7px;right:-7px;top:8px;border-top:2px dotted var(--line)}
.track i{position:absolute;top:2.5px;transform:translateX(-50%)}
.track i.line{top:8px;height:2.5px;transform:none;background:var(--sand);opacity:.55}
.v{font-variant-numeric:tabular-nums;color:var(--mute);white-space:nowrap;text-align:right;min-width:6.8em}.v strong{color:var(--moss);font-weight:600;margin-left:8px}
.note{margin-top:18px;font-size:16px;color:var(--mute);max-width:46em}
.flow{margin-top:34px;display:grid;gap:22px}
.flow p{font-size:16px;font-weight:600;margin-bottom:8px}
.seq{display:flex;flex-wrap:wrap;gap:6px}
.seq span{border-radius:7px;padding:7px 13px;font-size:15px;line-height:1.3;background:var(--card);border:1px solid var(--line)}
.seq span.m{background:var(--shade);border-color:var(--shade);color:var(--mute)}
.seq span.go{border-color:var(--moss);border-width:1.5px}
pre{margin:18px 0 0;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.65 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.85em}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:34px 56px;margin-top:36px}
.grid li{padding-top:11px;margin-top:11px;border-top:1px solid var(--line);font-size:17px}
ol{margin:30px 0 0;padding:0;list-style:none;counter-reset:s;max-width:760px}
ol>li{counter-increment:s;position:relative;padding-left:48px;margin-top:30px;min-width:0}
ol>li:before{content:counter(s);position:absolute;left:0;top:0;width:30px;height:30px;border-radius:50%;border:1.5px solid var(--moss);color:var(--moss);font-size:15px;font-weight:600;display:grid;place-items:center}
.aside{margin-top:14px;border-left:3px solid var(--moss);padding:2px 0 2px 16px;font-size:16px;color:var(--mute)}
.thanks{margin-top:104px;background:var(--shade);padding:76px 0 80px}
.thanks p{max-width:39em;margin-top:18px}
.limits li{padding:14px 0;border-top:1px solid var(--line);max-width:46em}
.limits{margin-top:28px}
details{border-top:1px solid var(--line);padding:18px 0}details:last-of-type{border-bottom:1px solid var(--line)}
summary{font-weight:600;cursor:pointer}details p{margin-top:12px;max-width:44em;font-size:16px}
.tw{overflow-x:auto}table{border-collapse:collapse;width:100%;margin-top:14px;font-size:15px}
th,td{text-align:left;padding:8px 14px 8px 0;border-bottom:1px solid var(--line);vertical-align:top}th{font-weight:600}td+td{font-variant-numeric:tabular-nums}
footer{padding-top:56px;padding-bottom:70px;font-size:16px;color:var(--mute)}footer p{max-width:44em;margin-top:12px}
button{font:inherit;font-size:16px;background:transparent;color:var(--ink);border:1px solid var(--sand);border-radius:7px;padding:7px 16px;cursor:pointer}button:hover{background:var(--shade)}
.linkbtn{border:0;padding:0;color:inherit;text-decoration:underline;text-underline-offset:3px}.linkbtn:hover{background:none}
#ask{position:fixed;left:24px;bottom:24px;z-index:8;max-width:380px;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 8px 30px rgba(43,37,29,.16);padding:18px 20px;font-size:16px;line-height:1.45}#ask[hidden]{display:none}#ask div{display:flex;gap:10px;margin-top:14px}
@media(max-width:860px){
.w{padding:0 20px}.hero,.grid{grid-template-columns:1fr;gap:26px}figure li{grid-template-columns:1fr auto;gap:2px 16px;padding:11px 0}.t{grid-column:1/-1}
.hero{padding-top:44px}h1{font-size:40px}h2{font-size:29px}section{padding-top:72px}
.gain{padding:24px 22px}.tw table{font-size:14px}.wide{display:none}nav{font-size:15px}pre{font-size:12.5px;padding:14px}.big{font-size:52px}figure{padding:4px 16px}
.thanks{margin-top:72px;padding:56px 0 60px}ol>li{padding-left:42px}
#ask{left:12px;right:12px;bottom:12px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
</style></head><body>
<div class="w">
<nav><b><img src="@ICON@" alt="">Browser Relay, tuned for speed</b><a href="@REPO@"><span class="wide">Code on </span>GitHub</a></nav>
<header class="hero">
<div>
<h1>Your agent finishes browser work <em>sooner</em></h1>
<p class="lead">Browser Relay lets an AI agent use the Chrome you are already signed in to. This version is tuned to get the job done in less time.</p>
<div class="cta"><a class="btn" href="#install">Install it</a><a href="@REPO@">Read the code</a></div>
</div>
<div class="gain"><p class="say">Browser commands run</p><p class="big">3.7× <span>faster on average</span></p>
<p class="say">than the original Browser Relay 1.5.4.</p>
<p class="also">The typical (median) command is about 2× faster, and whole AI jobs finish <strong>@FASTER@ sooner</strong>: @BEFORE@ s to @AFTER@ s for six jobs, all answers right.</p>
<p class="context">The average is a geometric mean over 49 everyday operations, 9 of them timed on a fresh tab for both builds; the largest gains are on tabs you are not looking at, where the original takes 1 to 2 seconds.</p></div>
</header>
<main>
<section id="commands">
<h2>Time for each command, against the original</h2>
<p class="lead">Familiar commands, no AI involved. Each pair of bars is drawn against the original's own time, so a shorter green bar means a bigger gain.</p>
@COMMANDS@
<p class="note">Typical milliseconds per command. All 49 operations are in <a href="@REPO@/blob/rajeev/main/docs/speed/README.md">the raw results</a>.</p>
</section>

<section id="total">
<h2>Whole AI jobs, start to finish</h2>
<p class="lead">Whole jobs finish @FASTER@ sooner. The same six browser jobs, done by Claude Sonnet 5.6 with the original Browser Relay 1.5.4 and by this version. Typical seconds per job; further left is quicker.</p>
@CHART@
<p class="note">Added together, the six jobs took @BEFORE@ seconds on the original and @AFTER@ seconds here. The likely range for the gain is 1.6× to 2.0×. All 36 runs gave the right answer. Measured with one model on one Apple silicon Mac, December 2026.</p>
<details style="margin-top:34px;border-bottom:1px solid var(--line)"><summary>The latest step on its own</summary>
<p>A separate, earlier measurement: <strong>our own previous build</strong>, not the original, against this version. It is part of the story above, so do not add or multiply the two. Six jobs, three runs each, all 72 right.</p>
<div class="tw"><table><tr><th>Model</th><th>Previous build</th><th>This step</th><th>Faster</th></tr>@STEP_ROWS@</table></div>
<p>Not every job gained: with Sonnet 5.6 the long-page job was slightly slower (20.9 s to 21.4 s).</p></details>
</section>

<section>
<h2>Several steps in one go</h2>
<p class="lead">Every command costs the model a turn of thinking. So the agent sends everything it can already predict together, and looks again only when something is new.</p>
<div class="flow">
<div><p>One step at a time</p><div class="seq"><span class="m">think</span><span>fill</span><span class="m">think</span><span>choose</span><span class="m">think</span><span>click</span><span class="m">think</span><span>wait</span><span class="m">think</span></div></div>
<div><p>A whole stretch at once</p><div class="seq"><span class="m">think</span><span class="go">fill, choose, click, wait</span><span class="m">think</span></div></div>
</div>
<p class="note">An illustration. Against the original, the middle run took @TURNS_AFTER@ model turns instead of @TURNS_BEFORE@.</p>
<pre>browser-relay actions --tab &lt;id&gt; \
  --session invoices --stdin &lt;&lt;'JSON'
[
 {"type":"fill","text":"Acme",
  "target":{"role":"textbox","name":"Client"}},
 {"type":"select","value":"Overdue",
  "target":{"role":"combobox","name":"Status"}},
 {"type":"click",
  "target":{"role":"button","name":"Apply"}},
 {"type":"wait",
  "target":{"role":"heading","name":"Results"}},
 {"type":"repeat",
  "action":{"type":"click",
   "target":{"role":"link","name":"Next page"}},
  "until":{
   "target":{"role":"link","name":"Invoice 204"}}},
 {"type":"click",
  "target":{"role":"link","name":"Invoice 204"}}
]
JSON</pre>
<p class="note">If a step meets something unexpected, the group stops there and says how far it got.</p>
</section>

<section>
<h2>What it adds to the original</h2>
<p class="lead">The original already runs grouped actions and scripts. These are the changes on top of version 1.5.4.</p>
<div class="grid">
<div><h3>Fewer turns of thinking</h3><ul>
<li>Pick from a dropdown by the words you see</li>
<li>Repeat a click or a scroll until something appears</li>
<li>Grouped steps from the command line give a slow button up to 5 seconds</li>
<li>A guide that asks the agent for a whole stretch of work at once</li></ul></div>
<div><h3>Less waiting inside each command</h3><ul>
<li>Clicks and waits answer as soon as the page does</li>
<li>Faster screenshots, with very large ones still packed to fit</li>
<li>A more direct line from the command to the relay</li></ul></div>
<div><h3>Easier to share your Chrome</h3><ul>
<li>Each agent session keeps its tabs in a named group</li>
<li>The older one-off commands respect sessions too</li>
<li>The extension reloads itself when it is out of date</li>
<li>Stricter checks on who may call the relay</li></ul></div>
<div><h3>Faults fixed</h3><ul>
<li>Scrolling a background tab no longer reports success without moving</li>
<li>A click in a newly added frame no longer lands on the page behind it</li>
<li>Scripts run on Node 26</li>
<li>The one-off <code>type --submit</code> and <code>key Enter</code> commands now submit the form. The original pressed the key without submitting</li></ul></div>
</div>
</section>

<section id="install">
<h2>Install</h2>
<p class="lead">You need desktop Chrome and Node.js 18 or newer.</p>
<ol>
<li><h3>Install this version</h3>
<pre>npm install -g https://<wbr>github.com/<wbr>Rajeev-SG/<wbr>browser-relay/<wbr>archive/<wbr>refs/heads/<wbr>rajeev/<wbr>main.tar.gz</pre>
<p class="aside">Use that address. <code>npm install -g @linsoai/browser-relay</code> and <code>browser-relay update</code> both fetch the original project's version and replace this one. To update, run the line above again. The install tries to register a background service for your user, as the original does.</p></li>
<li><h3>Add the extension to Chrome</h3>
<pre>browser-relay path</pre>
<p class="note">Open <code>chrome://extensions</code>, turn on Developer mode, choose Load unpacked and pick the folder that command prints.</p></li>
<li><h3>Check it, then tell your agent</h3>
<pre>browser-relay tabs
browser-relay skill install --agent claude-code codex</pre>
<p class="note">Your open tabs should be listed. If they are not, <code>browser-relay doctor</code> says why. Everything else works as in the <a href="@UPSTREAM@#readme">original instructions</a>.</p></li>
</ol>
</section>
</main>
</div>

<section class="thanks" id="credits"><div class="w">
<h2>Built on other people's good work</h2>
<p><a href="@UPSTREAM@">reliefeai</a> and its contributors made Browser Relay: the relay, the Chrome extension, the command line, the agent skill and remote mode. It is generous, careful work and it is why this project exists. Thank you.</p>
<p>Their work builds in turn on <a href="https://github.com/chengyixu/openclaw-browser-relay">chengyixu/openclaw-browser-relay</a>, with auto-attach ideas from <a href="https://github.com/blakesabatinelli/openclaw-chrome-relay">blakesabatinelli/openclaw-chrome-relay</a>.</p>
<p>Thank you to OpenAI too. 61 commits in the original project's history are authored as Codex, OpenAI's coding agent, and the original measured itself against Codex's browser tools.</p>
<p>The original did speed work of its own up to 1.5.4. The gains claimed here come from changes made after that. This is an independent project, not made, sponsored or endorsed by reliefeai or OpenAI. It keeps the original <a href="@REPO@/blob/rajeev/main/LICENSE">MIT licence</a> and copyright lines.</p>
</div></section>

<div class="w">
<section>
<h2>What to keep in mind</h2>
<ul class="limits">
<li>One model (Claude Sonnet 5.6) and one Mac, six jobs, three runs each. Your sites will differ.</li>
<li>This version's final choices were made after seeing results on these jobs, so they are not unseen tests for it.</li>
<li>Clicking inside a frame from another site is slightly slower: 64 ms against 50.</li>
<li>Model thinking is most of a whole job. That is why the 3.7× average for commands does not carry over: whole jobs finish @FASTER@ sooner.</li>
<li>What did not help: handing browser work to a second, fresh agent (1.0× to 1.1×), and using small decision models as pilots, which failed our accuracy marks.</li>
<li>In a stress test of very rapid page loads, Chromium itself crashed a few times with an earlier version of this speed work, and never without it. The cause is not known.</li>
<li>On Windows the check on which extension is connecting is not applied. Web pages are still refused there.</li>
<li>Builds are not published to npm.</li>
</ul>
</section>

<section>
<h2 style="margin-bottom:28px">The detail</h2>
<details><summary>How the comparison with the original was measured</summary>
<p>Claude Code, without a screen, did each job with Claude Sonnet 5.6 on top of a long conversation of about 152,000 tokens. Each build used its own relay, extension, command line and agent guide, with a fresh relay and throwaway browser for every run. Four jobs used local pages and two used public practice sites. The figure is the middle time of three runs for each job, added over the six.</p>
<p><a href="@REPO@/blob/rajeev/main/docs/speed/README.md">Method, raw results and how to recompute them</a></p></details>
<details><summary>How the latest step was measured</summary>
<p>The same way, with Claude Opus 5.6 and Claude Sonnet 5.6. Before is our 1.5.4-rg.6 with its agent guide. After is the build that became 1.5.4-rg.8, with the new guide. Security checks and two fixes were added afterwards and the timings were not repeated.</p></details>
<details><summary>Single operations, in milliseconds</summary>
<p>No model involved: the original 1.5.4 and this version. These are thousandths of a second, so most are hard to notice in a whole job.</p>
<div class="tw"><table><tr><th>Operation</th><th>Original</th><th>This version</th></tr>@OPS@</table></div>
<p>* Not like for like: the original pressed Enter without submitting the form, so it had less to do. This version submits it, and passed our check 24 times in 30 because the check looked for the key press on a page the submit had just reloaded.</p></details>
</section>
<footer>
<p>@UPDATED@. <a href="@REPO@">Get the code</a>.</p>
<p>This page counts visits with Google Analytics. <button type="button" class="linkbtn" id="choices">Change your choice</button></p>
</footer>
</div>
<div id="ask" role="region" aria-label="Visitor statistics" hidden>May we use a Google Analytics cookie to count visits? It is never used for ads.<div><button type="button" data-c="yes">Allow</button><button type="button" data-c="no">No thanks</button></div></div>
<script>
{const ask=document.querySelector("#ask");let c=null;try{c=localStorage.getItem("hcu-consent")}catch(e){}ask.hidden=!!c;
ask.querySelectorAll("button").forEach(b=>b.onclick=()=>{const v=b.dataset.c;try{localStorage.setItem("hcu-consent",v)}catch(e){}gtag("consent","update",{analytics_storage:v==="yes"?"granted":"denied"});ask.hidden=true});
document.querySelector("#choices").onclick=()=>{ask.hidden=false;ask.querySelector("button").focus()};
document.querySelectorAll('a[href^="@REPO@"]').forEach(a=>a.addEventListener("click",()=>gtag("event","fork_click",{link_url:a.href,link_text:a.textContent})))}
</script></body></html>
"""

for key, value in {
    "@CHART@": chart(), "@COMMANDS@": commands_chart(), "@FASTER@": FASTER, "@BEFORE@": str(TOTAL["seconds"][0]), "@AFTER@": str(TOTAL["seconds"][1]),
    "@TURNS_BEFORE@": f'{TOTAL["turns"][0]:g}', "@TURNS_AFTER@": f'{TOTAL["turns"][1]:g}',
    "@STEP_ROWS@": step_rows(), "@OPS@": ops_rows,
    "@UPDATED@": escape(D["updated"]), "@FACE@": FACE, "@ICON@": ICON,
    "@URL@": URL, "@REPO@": REPO, "@UPSTREAM@": UPSTREAM,
}.items():
    PAGE = PAGE.replace(key, value)
(HERE / "index.html").write_text(PAGE, encoding="utf-8")


def readme_chart():
    """The same dot plot as an SVG for the README."""
    width, row = 640, 34
    x = lambda v: 260 + v / TOP * 250
    out, y = [], 26
    out.append(f'<circle cx="8" cy="{y - 5}" r="5" fill="#fff" stroke="#a8967c" stroke-width="2.5"/><text x="20" y="{y}" class="m">Original 1.5.4</text>'
               f'<circle cx="160" cy="{y - 5}" r="6" fill="#2f6b4e"/><text x="172" y="{y}" class="m">This version</text>'
               f'<text x="{width}" y="{y}" text-anchor="end" class="m">seconds</text>')
    y += 8
    for name, b, a in TOTAL["tasks"]:
        y += row
        out.append(f'<text x="0" y="{y}">{escape(name)}</text>'
                   f'<path d="M260 {y - 5}H510" stroke="#e4d9c6" stroke-width="2" stroke-dasharray="2 4"/>'
                   f'<path d="M{x(min(a, b)):.1f} {y - 5}H{x(max(a, b)):.1f}" stroke="#a8967c" stroke-width="2.5"/>'
                   f'<circle cx="{x(b):.1f}" cy="{y - 5}" r="5" fill="#fff" stroke="#a8967c" stroke-width="2.5"/>'
                   f'<circle cx="{x(a):.1f}" cy="{y - 5}" r="6" fill="#2f6b4e"/>'
                   f'<text x="{width}" y="{y}" text-anchor="end" class="m">{b:.1f} <tspan fill="#2f6b4e" font-weight="700" dx="8">{a:.1f}</tspan></text>')
    height = y + 18
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 0 {width + 32} {height}" width="{width + 32}" height="{height}" '
            'font-family="Georgia, serif" font-size="15">'
            f'<style>text{{fill:#2b251d}}.m{{fill:#675d50}}</style><rect x="-16" width="{width + 32}" height="{height}" rx="12" fill="#fffdf9"/>'
            + "".join(out) + "</svg>\n")


def og_source():
    return (f"<!doctype html><meta charset='utf-8'><style>{FACE}"
            "body{margin:0;width:1200px;height:630px;background:#fbf6ee;color:#2b251d;font-family:Literata,serif;box-sizing:border-box;padding:64px 88px;position:relative;overflow:hidden}"
            "p{margin:0}.n{display:flex;gap:16px;align-items:center;font-size:30px;font-weight:600}img{width:52px;height:52px}"
            "h1{font-size:80px;line-height:1.14;letter-spacing:-.025em;font-weight:600;margin:52px 0 0;max-width:13em}em{font-style:normal;color:#2f6b4e}"
            ".g{margin-top:40px;font-size:34px;line-height:1.5;color:#2b251d}</style>"
            f'<p class="n"><img src="{ICON}" alt="">Browser Relay, tuned for speed</p>'
            "<h1>Browser commands run <em>3.7× faster</em> on average than the original</h1>"
            f'<p class="g">The typical command is about 2× faster.<br>Whole AI jobs finish {FASTER} sooner.</p>')


for flag, make in (("--readme-chart", readme_chart), ("--commands-chart", commands_svg), ("--og", og_source)):
    if flag in sys.argv:
        pathlib.Path(sys.argv[sys.argv.index(flag) + 1]).write_text(make(), encoding="utf-8")
