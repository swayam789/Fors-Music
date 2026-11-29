import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ClipboardPaste, LogIn, LogOut, RefreshCw } from "lucide-react";
import { native, type NativeSettings, type ToolsStatus } from "../api/ipc";
import { setSettings, toast, useStore } from "../player/store";
import { THEMES } from "../player/theme";
import { closeModal, openModal, Prompt, Switch } from "../components/ui";

export function LoginPrompt() {
  return (
    <div className="empty" style={{ padding: "50px 20px" }}>
      <LogIn size={40} />
      <div style={{ maxWidth: 420 }}>Sign in with your Google account to see your playlists, liked songs, albums and history, and to like and save music.</div>
      <div className="actions" style={{ justifyContent: "center" }}>
        <button className="btn primary" onClick={() => native.login()}><LogIn size={16} /> Sign in</button>
        <button className="btn" onClick={pasteCookies}><ClipboardPaste size={16} /> Paste cookies instead</button>
      </div>
    </div>
  );
}

export function pasteCookies() {
  openModal(
    <Prompt
      title="Sign in with browser cookies"
      message="If Google blocks the sign-in window, open music.youtube.com in your browser while signed in, press F12 → Network, click any request to music.youtube.com and copy the full value of the “cookie” request header here. It's stored only on this PC."
      placeholder="VISITOR_INFO1_LIVE=…; SAPISID=…; …"
      multiline confirm="Sign in"
      onSubmit={async (v) => { await native.setCookies(v); toast("Signed in"); }}
    />,
  );
}

function Row({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div><div className="lbl">{label}</div>{hint && <div className="hint">{hint}</div>}</div>
      {children}
    </div>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Space", "Play / pause"], ["Ctrl + → / ←", "Next / previous track"], ["→ / ←", "Seek 5 seconds"], ["↑ / ↓", "Volume"],
  ["M", "Mute"], ["S", "Shuffle"], ["R", "Repeat mode"], ["L", "Lyrics"], ["Q", "Queue"], ["F", "Now playing view"],
  ["Ctrl + K", "Search"], ["Ctrl + Shift + M", "Mini player"], ["Alt + ← / →", "Back / forward"], ["Media keys", "Work system-wide"],
];

export function SettingsPage() {
  const s = useStore((st) => st.settings);
  const loggedIn = useStore((st) => st.loggedIn);
  const account = useStore((st) => st.account);
  const [ns, setNs] = useState<NativeSettings | null>(null);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    native.getSettings().then(setNs);
    native.toolsStatus().then(setTools);
    listDevices(false);
  }, []);

  const saveNs = async (patch: Partial<NativeSettings>) => {
    if (!ns) return;
    const next = { ...ns, ...patch };
    setNs(next);
    await native.setSettings(next);
  };

  async function listDevices(ask: boolean) {
    try {
      let list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput");
      if (ask && list.every((d) => !d.label)) {
        // Chromium only reveals device names after a media permission is granted. Nothing is recorded.
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput");
      }
      setDevices(list);
    } catch (e) {
      toast(`Couldn't list audio devices: ${e}`, "error");
    }
  }

  const updateYtdlp = async () => {
    setUpdating(true);
    try { toast(await native.toolsUpdate() || "Up to date"); setTools(await native.toolsStatus()); }
    catch (e) { toast(String(e), "error"); }
    finally { setUpdating(false); }
  };

  const named = devices.filter((d) => d.label);

  return (
    <div className="page settings">
      <h1 className="title">Settings</h1>

      <div className="set-group">
        <h3>Appearance</h3>
        <div className="themes">
          {THEMES.map((t) => (
            <button key={t.id} className={`theme-card${s.theme === t.id ? " on" : ""}`} onClick={() => setSettings({ theme: t.id })}>
              <div className="sw" style={{ background: t.bg }}><i style={{ background: t.a }} /><i style={{ background: t.b }} /></div>
              <div className="nm">{t.name}</div>
            </button>
          ))}
        </div>
        <Row label="Reduce motion" hint="Turns off animations and transitions."><Switch on={s.reduceMotion} onChange={(v) => setSettings({ reduceMotion: v })} /></Row>
      </div>

      <div className="set-group">
        <h3>Playback</h3>
        <Row label="Crossfade" hint={s.crossfade ? `${s.crossfade} seconds between songs` : "Off — tracks still preload for near-gapless transitions"}>
          <input type="range" min={0} max={12} step={1} value={s.crossfade} onChange={(e) => setSettings({ crossfade: Number(e.target.value) })} style={{ width: 200, accentColor: "var(--accent)" }} />
        </Row>
        <Row label="Autoplay" hint="When the queue ends, keep playing similar music."><Switch on={s.autoplay} onChange={(v) => setSettings({ autoplay: v })} /></Row>
        <Row label="Playback speed" hint="Pitch is preserved.">
          <select className="field" value={s.speed} onChange={(e) => setSettings({ speed: Number(e.target.value) })}>
            {[0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2].map((v) => <option key={v} value={v}>{v === 1 ? "Normal (1×)" : `${v}×`}</option>)}
          </select>
        </Row>
        <Row label="Audio output" hint={named.length ? undefined : <>Windows only shares device names after a one-time permission. <a href="#" style={{ color: "var(--accent)" }} onClick={(e) => { e.preventDefault(); listDevices(true); }}>Show devices</a></>}>
          <select className="field" value={s.outputDevice} onChange={(e) => setSettings({ outputDevice: e.target.value })}>
            <option value="">System default</option>
            {named.filter((d) => d.deviceId !== "default").map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
          </select>
        </Row>
      </div>

      <div className="set-group">
        <h3>Desktop</h3>
        <Row label="Track change notifications" hint="Only shown when Fors Music isn't focused."><Switch on={s.notifications} onChange={(v) => setSettings({ notifications: v })} /></Row>
        <Row label="Close to tray" hint="Keep playing in the background when the window is closed."><Switch on={ns?.closeToTray ?? true} onChange={(v) => saveNs({ closeToTray: v })} /></Row>
        <Row label="Mini player when minimized"><Switch on={s.miniOnMinimize} onChange={(v) => setSettings({ miniOnMinimize: v })} /></Row>
        <Row label="Discord Rich Presence" hint={<>Shows “Listening to …” on your Discord profile. Needs an Application ID — create a free app named e.g. “YouTube Music” at the <a href="#" style={{ color: "var(--accent)" }} onClick={(e) => { e.preventDefault(); openUrl("https://discord.com/developers/applications"); }}>Discord Developer Portal</a> and paste its ID.</>}>
          <Switch on={ns?.discordEnabled ?? false} onChange={(v) => saveNs({ discordEnabled: v })} />
        </Row>
        {ns?.discordEnabled && (
          <Row label="Discord Application ID">
            <input className="field" style={{ width: 240, margin: 0 }} placeholder="123456789012345678" defaultValue={ns.discordClientId} onBlur={(e) => saveNs({ discordClientId: e.target.value.trim() })} />
          </Row>
        )}
      </div>

      <div className="set-group">
        <h3>Account</h3>
        {loggedIn ? (
          <Row label={account ? `Signed in as ${account.name}` : "Signed in"} hint={account?.handle}>
            <button className="btn" onClick={() => native.logout()}><LogOut size={16} /> Sign out</button>
          </Row>
        ) : (
          <Row label="Not signed in" hint="Sign in for your library, likes and personalized home.">
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn" onClick={pasteCookies}><ClipboardPaste size={16} /> Paste cookies</button>
              <button className="btn primary" onClick={() => native.login()}><LogIn size={16} /> Sign in</button>
            </div>
          </Row>
        )}
        <Row label="Use my account for audio streams" hint="Enables YouTube Music Premium audio quality and age-restricted songs. Uses your cookies with yt-dlp; heavy use may be rate-limited by Google.">
          <Switch on={ns?.streamWithAccount ?? false} onChange={(v) => saveNs({ streamWithAccount: v })} />
        </Row>
        <Row label="Content language / region">
          <div style={{ display: "flex", gap: 8 }}>
            <input className="field" style={{ width: 70, margin: 0 }} defaultValue={ns?.hl} key={`hl${ns?.hl}`} onBlur={(e) => saveNs({ hl: e.target.value.trim() || "en" })} title="Language (e.g. en, de, ja)" />
            <input className="field" style={{ width: 70, margin: 0 }} defaultValue={ns?.gl} key={`gl${ns?.gl}`} onBlur={(e) => saveNs({ gl: e.target.value.trim().toUpperCase() || "US" })} title="Region (e.g. US, GB, NP)" />
          </div>
        </Row>
      </div>

      <div className="set-group">
        <h3>Audio engine</h3>
        <Row label="yt-dlp" hint={tools?.ytdlp ? `${tools.ytdlpVersion ?? "unknown version"} · ${tools.managed ? "managed by Fors Music, auto-updates" : tools.ytdlp}` : "Not installed"}>
          <button className="btn" onClick={updateYtdlp} disabled={updating || !tools?.managed}><RefreshCw size={16} className={updating ? "spin" : ""} /> {updating ? "Updating…" : "Update now"}</button>
        </Row>
        <Row label="JavaScript runtime (Deno)" hint={tools?.deno ? tools.deno : "Not installed — required by yt-dlp for reliable YouTube playback"}>
          {!tools?.deno || !tools?.ytdlp ? <button className="btn primary" onClick={() => native.toolsInstall().then(() => native.toolsStatus().then(setTools), (e) => toast(String(e), "error"))}>Install</button> : <span className="dim">Ready</span>}
        </Row>
      </div>

      <div className="set-group">
        <h3>Keyboard shortcuts</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", padding: "6px 20px 16px", gap: "8px 24px" }}>
          {SHORTCUTS.map(([k, d]) => <div key={k} style={{ display: "flex", justifyContent: "space-between" }}><span className="muted">{d}</span><span className="kbd">{k}</span></div>)}
        </div>
      </div>

      <div className="set-group">
        <h3>About</h3>
        <Row label="Fors Music 1.0" hint="An unofficial desktop client. Not affiliated with or endorsed by Google or YouTube. Synced lyrics from LRCLIB.">
          <button className="btn" onClick={() => { closeModal(); native.quit(); }}>Quit Fors Music</button>
        </Row>
      </div>
    </div>
  );
}
