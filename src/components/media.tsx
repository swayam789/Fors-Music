import { memo, useRef } from "react";
import { ChevronLeft, ChevronRight, Download, Heart, MoreHorizontal, Play, Pause, CheckCircle2 } from "lucide-react";
import { fmtTime, type Item, type Section, type Track } from "../api/yt";
import { navigate, playTracks, useStore } from "../player/store";
import { engine, prefetchOnHover, setLike } from "../player/engine";
import { download, itemMenu, openItem, playItem, trackMenu } from "../player/actions";
import { Equalizer, Img } from "./ui";

export function ArtistLinks({ artists }: { artists: Track["artists"] }) {
  if (!artists.length) return <span>Unknown artist</span>;
  return (
    <>
      {artists.map((a, i) => (
        <span key={i}>
          {i > 0 && ", "}
          {a.id ? <a href="#" onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate({ name: "browse", id: a.id! }); }}>{a.name}</a> : a.name}
        </span>
      ))}
    </>
  );
}

interface RowProps {
  t: Track; i: number; list: Track[]; showAlbum: boolean; numbered: boolean;
  ctx?: { playlistId?: string; owned?: boolean; onRemoved?: () => void };
}

const TrackRow = memo(function TrackRow({ t, i, list, showAlbum, numbered, ctx }: RowProps) {
  const isCur = useStore((s) => s.queue[s.index]?.videoId === t.videoId);
  const playing = useStore((s) => s.playing);
  const like = useStore((s) => s.likeStatus[t.videoId] ?? t.likeStatus);
  const dl = useStore((s) => s.downloads[t.videoId]);
  const downloaded = useStore((s) => s.downloaded.has(t.videoId));
  const play = () => (isCur ? engine.toggle() : playTracks(list, i));
  return (
    <div className={`trow${showAlbum ? "" : " noalbum"}${isCur ? " playing" : ""}`} onDoubleClick={play} onContextMenu={(e) => trackMenu(e, t, ctx)}
      onMouseEnter={() => !t.local && prefetchOnHover(t.videoId)} onMouseLeave={() => prefetchOnHover(null)}>
      <div className={`idx${numbered ? " num" : ""}`}>
        {numbered ? (isCur ? <Equalizer paused={!playing} /> : <span>{i + 1}</span>) : <Img src={t.thumbnail} />}
        <button className="hover-play" onClick={play} aria-label="Play">{isCur && playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
      </div>
      <div className="main-col">
        <div className="tt">
          {!numbered && isCur && <Equalizer paused={!playing} />}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{t.title}</span>
          {t.explicit && <span className="badge-e">E</span>}
          {downloaded && <CheckCircle2 size={14} className="badge-dl" />}
          {dl?.state === "downloading" && <span className="dim" style={{ fontSize: 11 }}>{Math.round(dl.percent)}%</span>}
        </div>
        <div className="ta"><ArtistLinks artists={t.artists} />{t.isVideo && <span className="dim"> · Video</span>}</div>
      </div>
      {showAlbum && (
        <div className="alb">
          {t.album ? t.album.id ? <a href="#" onClick={(e) => { e.preventDefault(); navigate({ name: "browse", id: t.album!.id! }); }}>{t.album.name}</a> : t.album.name : ""}
        </div>
      )}
      <div className={`row-actions${like === "LIKE" ? " keep" : ""}`}>
        <button className={`iconbtn sm${like === "LIKE" ? " on" : ""}`} title="Like" onClick={() => setLike(t.videoId, like === "LIKE" ? "INDIFFERENT" : "LIKE")}>
          <Heart size={16} fill={like === "LIKE" ? "currentColor" : "none"} />
        </button>
        {!t.local && !downloaded && <button className="iconbtn sm" title="Download" onClick={() => download([t])}><Download size={16} /></button>}
        <button className="iconbtn sm" title="More" onClick={(e) => trackMenu(e, t, ctx)}><MoreHorizontal size={16} /></button>
      </div>
      <div className="dur">{t.duration ? fmtTime(t.duration) : ""}</div>
    </div>
  );
});

export function TrackList({ tracks, showAlbum = true, numbered = false, ctx }: { tracks: Track[]; showAlbum?: boolean; numbered?: boolean; ctx?: RowProps["ctx"] }) {
  const hasAlbum = showAlbum && tracks.some((t) => t.album);
  return (
    <div className="tracklist">
      {tracks.map((t, i) => <TrackRow key={`${t.videoId}-${t.setVideoId ?? i}`} t={t} i={i} list={tracks} showAlbum={hasAlbum} numbered={numbered} ctx={ctx} />)}
    </div>
  );
}

export const Card = memo(function Card({ item }: { item: Item }) {
  const round = item.kind === "artist";
  const wide = item.kind === "video";
  return (
    <div className={`card${round ? " round" : ""}${wide ? " wide" : ""}`} onClick={() => openItem(item)} onContextMenu={(e) => itemMenu(e, item)}>
      <div className="art">
        <Img src={item.thumbnail} />
        {item.kind !== "artist" && (
          <button className="fab play-fab" onClick={(e) => { e.stopPropagation(); playItem(item); }} aria-label="Play"><Play size={20} fill="currentColor" /></button>
        )}
      </div>
      <div className="ct" title={item.title}>{item.title}</div>
      <div className="cs">{item.subtitle}</div>
    </div>
  );
});

export function Carousel({ items }: { items: Item[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = (d: number) => ref.current?.scrollBy({ left: d * (ref.current.clientWidth - 120), behavior: "smooth" });
  return (
    <div className="carousel-wrap">
      <button className="iconbtn arrow l" onClick={() => scroll(-1)}><ChevronLeft size={18} /></button>
      <div className="carousel" ref={ref}>{items.map((it, i) => <Card key={i} item={it} />)}</div>
      <button className="iconbtn arrow r" onClick={() => scroll(1)}><ChevronRight size={18} /></button>
    </div>
  );
}

export function SectionView({ s, ctx }: { s: Section; ctx?: RowProps["ctx"] }) {
  const tracks = s.items.filter((i) => i.track).map((i) => i.track!);
  const nonTracks = s.items.filter((i) => !i.track);
  const asList = s.layout === "list" || (s.layout !== "card" && tracks.length === s.items.length && s.items.length > 0 && s.items[0].kind !== "video" && s.layout !== "carousel");
  return (
    <section className="section">
      {s.title && (
        <div className="section-head">
          <h2>{s.title}</h2>
          {s.more && <button className="linkbtn" onClick={() => navigate({ name: "browse", id: s.more!.browseId, params: s.more!.params })}>See all</button>}
        </div>
      )}
      {s.layout === "card" ? (
        <TopResult s={s} />
      ) : asList ? (
        <>
          {tracks.length > 0 && <TrackList tracks={tracks} ctx={ctx} />}
          {nonTracks.length > 0 && <div className="grid" style={{ marginTop: 12 }}>{nonTracks.map((it, i) => <Card key={i} item={it} />)}</div>}
        </>
      ) : s.layout === "grid" ? (
        <div className="grid">{s.items.map((it, i) => <Card key={i} item={it} />)}</div>
      ) : (
        <Carousel items={s.items} />
      )}
    </section>
  );
}

function TopResult({ s }: { s: Section }) {
  const [top, ...rest] = s.items;
  const tracks = rest.filter((i) => i.track).map((i) => i.track!);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(260px, 340px) 1fr", gap: 24, alignItems: "start" }}>
      <div className="set-group" style={{ padding: 20, marginBottom: 0, cursor: "pointer" }} onClick={() => openItem(top)} onContextMenu={(e) => itemMenu(e, top)}>
        <Img src={top.thumbnail} style={{ width: 120, height: 120, borderRadius: top.kind === "artist" ? "50%" : 10, objectFit: "cover" }} />
        <div className="tt" style={{ fontSize: 24, fontWeight: 800, marginTop: 14 }}>{top.title}</div>
        <div className="ta" style={{ marginBottom: 14 }}>{top.subtitle}</div>
        <button className="btn primary" onClick={(e) => { e.stopPropagation(); playItem(top); }}><Play size={16} fill="currentColor" /> Play</button>
      </div>
      <div>{tracks.length > 0 ? <TrackList tracks={tracks.slice(0, 4)} showAlbum={false} /> : <div className="grid">{rest.map((it, i) => <Card key={i} item={it} />)}</div>}</div>
    </div>
  );
}
