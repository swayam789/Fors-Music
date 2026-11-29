// User-facing actions shared by rows, cards, the player bar and context menus.
import { writeText } from "./clipboard";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Disc3, Download, Heart, HeartOff, ListEnd, ListPlus, ListStart, Link2, Radio, Trash2, User, ExternalLink, Library, Shuffle, Play,
} from "lucide-react";
import { native, TrackMeta } from "../api/ipc";
import * as yt from "../api/yt";
import type { Item, Track } from "../api/yt";
import { addToQueue, navigate, playNext, playTracks, toast, useStore } from "./store";
import { playPlaylistId, setLike, startRadio } from "./engine";
import { closeModal, Img, openMenu, openModal, Prompt } from "../components/ui";
import { useEffect, useState } from "react";

const get = useStore.getState;

export const toMeta = (t: Track): TrackMeta => ({
  id: t.videoId, title: t.title, artist: yt.artistNames(t), artistId: t.artists[0]?.id,
  album: t.album?.name, albumId: t.album?.id, duration: t.duration, thumbnail: t.thumbnail,
});

export async function download(tracks: Track[]) {
  const list = tracks.filter((t) => !t.local && !get().downloaded.has(t.videoId));
  if (!list.length) return toast("Already downloaded");
  if (!get().toolsReady) return toast("The audio engine is still being set up — try again in a moment.", "error");
  await native.download(list.map(toMeta));
  toast(list.length === 1 ? `Downloading "${list[0].title}"` : `Downloading ${list.length} tracks`);
}

export async function removeDownload(id: string) {
  await native.deleteDownload(id);
  toast("Removed from downloads");
}

export function openItem(item: Item) {
  if (item.browseId) return navigate({ name: "browse", id: item.browseId, params: item.params });
  if (item.track) return playTracks([item.track]);
  if (item.playlistId) return playPlaylistId(item.playlistId);
}

export function playItem(item: Item, shuffle = false) {
  if (item.track) return playTracks([item.track]);
  if (item.playlistId && !item.browseId) return playPlaylistId(item.playlistId, shuffle);
  if (item.browseId) return playBrowse(item.browseId, shuffle);
}

/** Play an album/playlist/artist without navigating. */
export async function playBrowse(browseId: string, shuffle = false) {
  try {
    if (browseId.startsWith("UC")) {
      const p = await yt.browse(browseId);
      if (p.header?.shufflePlaylistId) return playPlaylistId(p.header.shufflePlaylistId, shuffle);
      if (p.header?.radioPlaylistId) return playPlaylistId(p.header.radioPlaylistId);
      const songs = p.sections.flatMap((s) => s.items).filter((i) => i.track).map((i) => i.track!);
      return playTracks(songs, 0, { shuffle });
    }
    const p = await yt.browse(browseId);
    const tracks = p.sections.flatMap((s) => s.items).filter((i) => i.track).map((i) => i.track!);
    if (tracks.length) playTracks(tracks, 0, { shuffle });
    else if (p.audioPlaylistId) playPlaylistId(p.audioPlaylistId, shuffle);
  } catch (e) {
    toast(`Couldn't load: ${e}`, "error");
  }
}

export function copyLink(url: string) {
  writeText(url).then(() => toast("Link copied"), () => toast(url));
}

export function addToPlaylistDialog(tracks: Track[]) {
  if (!get().loggedIn) return toast("Sign in to manage playlists", "error");
  openModal(<AddToPlaylist tracks={tracks} />);
}

function AddToPlaylist({ tracks }: { tracks: Track[] }) {
  const [lists, setLists] = useState<Item[] | null>(null);
  useEffect(() => { yt.myPlaylists().then(setLists).catch((e) => { toast(String(e), "error"); setLists([]); }); }, []);
  const add = async (pl: Item) => {
    try { await yt.addToPlaylist(pl.browseId!, tracks.map((t) => t.videoId)); toast(`Added to ${pl.title}`); closeModal(); }
    catch (e) { toast(`Couldn't add: ${e}`, "error"); }
  };
  const create = () => openModal(
    <Prompt title="New playlist" placeholder="Playlist name" confirm="Create" onSubmit={async (name) => {
      await yt.createPlaylist(name, "", "PRIVATE", tracks.map((t) => t.videoId));
      toast(`Created "${name}"`);
      window.dispatchEvent(new Event("fors:playlists-changed"));
    }} />,
  );
  return (
    <>
      <h3>Add to playlist</h3>
      <p>{tracks.length === 1 ? tracks[0].title : `${tracks.length} tracks`}</p>
      <button className="btn" style={{ marginBottom: 10 }} onClick={create}><ListPlus size={16} /> New playlist</button>
      <div className="pl-list">
        {lists == null && <div className="skeleton" style={{ height: 120 }} />}
        {lists?.map((pl) => (
          <button key={pl.browseId} className="nav-item" onClick={() => add(pl)}>
            <Img src={pl.thumbnail} className="thumb" />{pl.title}
          </button>
        ))}
        {lists?.length === 0 && <div className="dim" style={{ padding: 12 }}>No playlists yet.</div>}
      </div>
    </>
  );
}

export function trackMenu(e: React.MouseEvent, t: Track, ctx: { playlistId?: string; owned?: boolean; onRemoved?: () => void } = {}) {
  e.preventDefault();
  e.stopPropagation();
  const st = get();
  const liked = (st.likeStatus[t.videoId] ?? t.likeStatus) === "LIKE";
  const downloaded = st.downloaded.has(t.videoId);
  const url = `https://music.youtube.com/watch?v=${t.videoId}`;
  const items = [
    { label: "Play next", icon: <ListStart size={16} />, onClick: () => { playNext([t]); toast("Playing next"); } },
    { label: "Add to queue", icon: <ListEnd size={16} />, onClick: () => { addToQueue([t]); toast("Added to queue"); } },
    { label: "Start radio", icon: <Radio size={16} />, onClick: () => startRadio(t) },
    { sep: true, label: "" },
    { label: liked ? "Remove from liked songs" : "Like", icon: liked ? <HeartOff size={16} /> : <Heart size={16} />, onClick: () => setLike(t.videoId, liked ? "INDIFFERENT" : "LIKE") },
    { label: "Add to playlist…", icon: <ListPlus size={16} />, onClick: () => addToPlaylistDialog([t]) },
    ...(t.libraryAdd && st.loggedIn ? [{ label: "Save to library", icon: <Library size={16} />, onClick: () => yt.libraryFeedback(t.libraryAdd!).then(() => toast("Saved to library")) }] : []),
    ...(t.libraryRemove && st.loggedIn ? [{ label: "Remove from library", icon: <Library size={16} />, onClick: () => yt.libraryFeedback(t.libraryRemove!).then(() => toast("Removed from library")) }] : []),
    downloaded
      ? { label: "Remove download", icon: <Trash2 size={16} />, onClick: () => removeDownload(t.videoId) }
      : { label: "Download", icon: <Download size={16} />, onClick: () => download([t]) },
    ...(ctx.owned && ctx.playlistId && t.setVideoId ? [{
      label: "Remove from this playlist", icon: <Trash2 size={16} />, danger: true,
      onClick: () => yt.removeFromPlaylist(ctx.playlistId!, [{ videoId: t.videoId, setVideoId: t.setVideoId! }]).then(() => { toast("Removed"); ctx.onRemoved?.(); }, (err) => toast(String(err), "error")),
    }] : []),
    { sep: true, label: "" },
    ...(t.album?.id ? [{ label: "Go to album", icon: <Disc3 size={16} />, onClick: () => navigate({ name: "browse", id: t.album!.id! }) }] : []),
    ...t.artists.filter((a) => a.id).slice(0, 2).map((a) => ({ label: `Go to ${a.name}`, icon: <User size={16} />, onClick: () => navigate({ name: "browse", id: a.id! }) })),
    { label: "Copy link", icon: <Link2 size={16} />, onClick: () => copyLink(url) },
    { label: "Open in browser", icon: <ExternalLink size={16} />, onClick: () => openUrl(url) },
  ];
  openMenu(e, items, { title: t.title, sub: yt.artistNames(t), img: t.thumbnail });
}

export function itemMenu(e: React.MouseEvent, item: Item) {
  if (item.track) return trackMenu(e, item.track);
  e.preventDefault();
  e.stopPropagation();
  const url = item.browseId
    ? item.browseId.startsWith("UC") ? `https://music.youtube.com/channel/${item.browseId}`
      : item.browseId.startsWith("VL") ? `https://music.youtube.com/playlist?list=${item.browseId.slice(2)}`
      : `https://music.youtube.com/browse/${item.browseId}`
    : `https://music.youtube.com/playlist?list=${item.playlistId}`;
  openMenu(e, [
    { label: "Play", icon: <Play size={16} />, onClick: () => playItem(item) },
    ...(item.kind !== "artist" ? [{ label: "Shuffle play", icon: <Shuffle size={16} />, onClick: () => playItem(item, true) }] : []),
    ...(item.browseId ? [{ label: "Open", icon: <ExternalLink size={16} />, onClick: () => openItem(item) }] : []),
    { label: "Copy link", icon: <Link2 size={16} />, onClick: () => copyLink(url) },
    { label: "Open in browser", icon: <ExternalLink size={16} />, onClick: () => openUrl(url) },
  ], { title: item.title, sub: item.subtitle, img: item.thumbnail });
}
