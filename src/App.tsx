import { FfmpegCard, FfmpegMissingDialog } from "./FfmpegPanel";
import { UpdateButton } from "./UpdateButton";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { BatchMark } from "./BatchMark";
import Editor from "./editor/Editor";
import { VideoEditor } from "./video/VideoEditor";
import {
  deletePermanent,
  openExternal,
  fileInfo,
  fileExif,
  stripGps,
  findSimilar,
  cancelSimilar,
  type ExifSummary,
  COMPUTER,
  goUp as goUpApi,
  launchArgs,
  studioInfo,
  openInStudio as openInStudioApi,
  openRepo,
  openAuthor,
  listDir,
  listDrives,
  quickAccess,
  loadConfig,
  openRoot,
  pasteFiles,
  moveTo,
  createFolder,
  revealInExplorer,
  recycle,
  renameFile,
  saveConfig,
  saveEdit,
  suggestTilt,
  catalogFolder,
  catalogSet,
  watchFolder,
  type Meta,
  thumbnail,
  transform,
  userFolder,
  mediaUrl,
  cacheSize,
  cacheClear,
  type BatchReport,
  type Config,
  type Entry,
  type FileInfo,
  type FolderView,
  diagnostics,
  openLogDir,
} from "./api";
import {
  bytesToBase64,
  fileExt,
  formatBig,
  formatSize,
  formatWhen,
  sortEntries,
  type IconSize,
  type SortDir,
  type SortKey,
} from "./format";
import { STYLE_THUMBS } from "./editor/styleThumbs";
import { renderLookBlob } from "./LookBar";
import type { Preset } from "./editor/editorPresets";
import { Badge, LABELS, RatingBar } from "./Rating";
import { Breadcrumb } from "./Breadcrumb";
import { HeadMenu, MenuItem } from "./HeadMenu";
import { Compare, COMPARE_MAX } from "./Compare";
import { Cull } from "./Cull";
import { tally } from "./cullMath";
import { HardDrive, ImageIcon, Info, MessageSquareWarning, Palette, type LucideIcon } from "lucide-react";
import { KeysPanel } from "./KeysPanel";
import { Tree } from "./Tree";
import { N_, setLang, t, tn, useLang } from "./i18n";
import { Viewer } from "./Viewer";
import {
  ChevronGlyph, CompareGlyph, CullGlyph, CopyGlyph, CutGlyph, EditGlyph, ViewGlyph, SettingsGlyph, StampGlyph, SpinnerGlyph, ToolsGlyph, DownGlyph, FilterGlyph, FitGlyph, FolderGlyph, GridGlyph, LargeGlyph, LinesGlyph,
  FileGlyph, MoveGlyph, NameGlyph, NewFolderGlyph, RefreshGlyph, MoreGlyph, KeysGlyph, CheckGlyph, OpenGlyph, PathGlyph, RenameGlyph, RevealGlyph, PanelGlyph, PasteGlyph, RatioGlyph, SelectTypeGlyph, SizeGlyph, StudioGlyph, TrashGlyph, TypeGlyph, UpGlyph,
  KindBadge,
} from "./icons";

const VIEW = {
  list: { cell: 100000, row: 52, gap: 4 },
  medium: { cell: 132, row: 164, gap: 10 },
  large: { cell: 180, row: 196, gap: 12 },
} as const;

const ICON_EDGE: Record<IconSize, number> = { list: 96, medium: 256, large: 480 };

function previewBucket(height: number) {
  const px = Math.max(160, (height - 36) * 2);
  for (const step of [320, 480, 768, 1024]) {
    if (px <= step) return step;
  }
  return 1024;
}

const EMPTY_CONFIG: Config = {
  lastFolder: null,
  shiftDeleteWithoutAsking: false,
  filmstrip: false,
  discardEditWithoutAsking: false,
  dupMaxDist: 4,
  jpegQuality: 95,
  webpQuality: 90,
  avifQuality: 80,
  folderPreviews: true,
  cacheMaxMb: 1024,
  language: "auto",
};

type SettingsTab = "about" | "look" | "photos" | "storage" | "confirm";
/** Pestañas de Configuración: la primera es la del programa, las demás los ajustes. */
const SETTINGS_TABS: [SettingsTab, string, LucideIcon][] = [
  ["about", N_("Acerca de"), Info],
  ["look", N_("Apariencia"), Palette],
  ["photos", N_("Fotos"), ImageIcon],
  ["storage", N_("Almacenamiento"), HardDrive],
  ["confirm", N_("Confirmaciones"), MessageSquareWarning],
];

const LAYOUT_KEY = "pv.layout";

type Layout = {
  sideW: number;
  previewH: number;
  foldersOpen: boolean;
  iconSize: IconSize;
  folderView: "list" | "grid";
  previewMode: "fit" | "ratio" | "native";
  sortKey: SortKey;
  sortDir: SortDir;
};

/** Distribución guardada de la última vez (tamaños de paneles, vistas y orden). */
function readLayout(): Partial<Layout> {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<Layout>;
    const out: Partial<Layout> = {};
    if (typeof raw.sideW === "number") out.sideW = Math.min(700, Math.max(200, raw.sideW));
    if (typeof raw.previewH === "number") out.previewH = Math.min(900, Math.max(140, raw.previewH));
    if (typeof raw.foldersOpen === "boolean") out.foldersOpen = raw.foldersOpen;
    if (raw.iconSize === "list" || raw.iconSize === "medium" || raw.iconSize === "large") out.iconSize = raw.iconSize;
    if (raw.folderView === "list" || raw.folderView === "grid") out.folderView = raw.folderView;
    if (raw.previewMode === "fit" || raw.previewMode === "ratio" || raw.previewMode === "native") out.previewMode = raw.previewMode;
    if (raw.sortKey === "name" || raw.sortKey === "type" || raw.sortKey === "size") out.sortKey = raw.sortKey;
    if (raw.sortDir === "asc" || raw.sortDir === "desc") out.sortDir = raw.sortDir;
    return out;
  } catch {
    return {};
  }
}
const SAVED = readLayout();

export default function App() {
  useLang();
  const [config, setConfig] = useState<Config>(EMPTY_CONFIG);
  const [root, setRoot] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [files, setFiles] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState<string | null>(null);
  const [viewer, setViewer] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editBase, setEditBase] = useState("");
  const [iconSize, setIconSize] = useState<IconSize>(SAVED.iconSize ?? "large");
  const [folderView, setFolderView] = useState<"list" | "grid">(SAVED.folderView ?? "list");
  const [drives, setDrives] = useState<Entry[]>([]);
  const [quick, setQuick] = useState<Entry[]>([]);
  const [foldersOpen, setFoldersOpen] = useState(SAVED.foldersOpen ?? true);
  const [editorDirty, setEditorDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [forgetDiscard, setForgetDiscard] = useState(false);
  const [clip, setClip] = useState<{ paths: string[]; cut: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [compareFiles, setCompareFiles] = useState<Entry[] | null>(null);
  const [cullItems, setCullItems] = useState<Entry[] | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const [meta, setMeta] = useState<Record<string, Meta>>({});
  const [filterRating, setFilterRating] = useState(0);
  const [filterLabel, setFilterLabel] = useState("");
  const [toolsOpen, setToolsOpen] = useState(() => {
    try {
      return localStorage.getItem("pv.tools") === "1";
    } catch {
      return false;
    }
  });
  const [dupCount, setDupCount] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("about");
  const [batchOpen, setBatchOpen] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  useEffect(() => {
    void getVersion().then(setAppVersion).catch(() => undefined);
  }, []);
  const currentRef = useRef<string | null>(null);
  const [editorStart, setEditorStart] = useState<{ tool?: "fill"; mode?: "replace" }>({});
  const trail = useRef<string[]>([]);
  const trailAt = useRef(-1);
  const [trailMark, setTrailMark] = useState({ at: -1, len: 0 });
  const [sideW, setSideW] = useState(SAVED.sideW ?? 292);
  const [previewH, setPreviewH] = useState(SAVED.previewH ?? 300);
  const [previewOpen, setPreviewOpen] = useState(() => {
    try {
      return localStorage.getItem("pv.preview") !== "0";
    } catch {
      return true;
    }
  });
  const togglePreview = () =>
    setPreviewOpen((v) => {
      try {
        localStorage.setItem("pv.preview", v ? "0" : "1");
      } catch {
        /* sin almacenamiento */
      }
      return !v;
    });
  const [previewMode, setPreviewMode] = useState<"fit" | "ratio" | "native">(SAVED.previewMode ?? "fit");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [draft, setDraft] = useState("");
  const renamingRef = useRef<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>(SAVED.sortKey ?? "name");
  const [sortDir, setSortDir] = useState<SortDir>(SAVED.sortDir ?? "asc");
  useEffect(() => {
    const layout: Layout = { sideW, previewH, foldersOpen, iconSize, folderView, previewMode, sortKey, sortDir };
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      /* sin almacenamiento: se pierde solo la distribución */
    }
  }, [sideW, previewH, foldersOpen, iconSize, folderView, previewMode, sortKey, sortDir]);
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [exif, setExif] = useState<ExifSummary | null>(null);
  const [dupes, setDupes] = useState<string[][] | null>(null);
  const [dupBusy, setDupBusy] = useState(false);
  const [dupIdx, setDupIdx] = useState(0);
  const [dupPick, setDupPick] = useState<Record<string, boolean>>({});
  const [columns, setColumns] = useState(4);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [confirmPaths, setConfirmPaths] = useState<string[] | null>(null);
  const [remember, setRemember] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [thumbRev, setThumbRev] = useState(0);
  const anchor = useRef(0);
  const thumbs = useRef<Record<string, string>>({});
  const sharpBest = useRef<Record<string, { edge: number; url: string }>>({});
  const queuedFast = useRef(new Set<string>());
  // Mosaico de carpetas: pide solo la rápida (caché de Windows). Si Windows no la tiene, se pide una nítida chica.
  const fastFailed = useRef(new Set<string>());
  const wantsFallback = useRef(new Set<string>());
  const queuedSharp = useRef(new Set<string>());
  const fastJobs = useRef<Entry[]>([]);
  const sharpJobs = useRef<{ entry: Entry; edge: number }[]>([]);
  const fastRunning = useRef(0);
  const sharpRunning = useRef(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const openPathRef = useRef<(path: string) => void>(() => {});

  function rememberThumb(key: string, url: string) {
    thumbs.current[key] = url;
    setThumbRev((value) => value + 1);
  }

  function pumpFast() {
    while (fastRunning.current < 4 && fastJobs.current.length > 0) {
      const entry = fastJobs.current.shift();
      if (!entry) return;
      const base = `${entry.path}|${entry.modifiedMs}`;
      fastRunning.current += 1;
      thumbnail(entry.path, 256, "fast")
        .then((data) => rememberThumb(`${base}|fast`, `data:image/jpeg;base64,${data}`))
        .catch(() => {
          fastFailed.current.add(base);
          if (wantsFallback.current.delete(base)) requestThumb(entry, MOSAIC_FALLBACK_EDGE);
        })
        .finally(() => {
          fastRunning.current -= 1;
          pumpFast();
        });
    }
  }

  function pumpSharp() {
    while (sharpRunning.current < 2 && sharpJobs.current.length > 0) {
      const job = sharpJobs.current.shift();
      if (!job) return;
      const base = `${job.entry.path}|${job.entry.modifiedMs}`;
      sharpRunning.current += 1;
      thumbnail(job.entry.path, job.edge, "sharp")
        .then((data) => {
          const url = `data:image/jpeg;base64,${data}`;
          const prev = sharpBest.current[base];
          if (!prev || job.edge >= prev.edge) sharpBest.current[base] = { edge: job.edge, url };
          rememberThumb(`${base}|${job.edge}`, url);
        })
        .catch(() => undefined)
        .finally(() => {
          sharpRunning.current -= 1;
          pumpSharp();
        });
    }
  }

  /** `edge` 0 = solo la rápida (mosaico); si la rápida no existe, cae a una nítida de `MOSAIC_FALLBACK_EDGE`. */
  function requestThumb(entry: Entry, edge: number) {
    if (!isMedia(entry)) return;
    const base = `${entry.path}|${entry.modifiedMs}`;
    if (edge === 0) {
      if (fastFailed.current.has(base)) edge = MOSAIC_FALLBACK_EDGE;
      else if (!thumbs.current[`${base}|fast`]) wantsFallback.current.add(base);
    }
    if (!thumbs.current[`${base}|fast`] && !queuedFast.current.has(base)) {
      queuedFast.current.add(base);
      fastJobs.current.push(entry);
      pumpFast();
    }
    if ((sharpBest.current[base]?.edge ?? 0) >= edge || queuedSharp.current.has(`${base}|${edge}`)) return;
    queuedSharp.current.add(`${base}|${edge}`);
    sharpJobs.current.push({ entry, edge });
    pumpSharp();
  }

  function srcFor(entry: Entry, edge: number) {
    const base = `${entry.path}|${entry.modifiedMs}`;
    const sharp = sharpBest.current[base];
    if (sharp && sharp.edge >= edge) return sharp.url;
    return thumbs.current[`${base}|fast`] || sharp?.url;
  }

  function rememberDirs(view: FolderView) {
    setChildren((prev) => ({
      ...prev,
      [view.path]: view.entries.filter((entry) => entry.kind === "dir"),
    }));
  }

  function showMedia(entries: Entry[], wanted: string | null) {
    setFiles(entries);
    const hit = entries.find((entry) => entry.path === wanted) ?? entries.find(isMedia) ?? entries[0] ?? null;
    setFocus(hit?.path ?? null);
    setSelected(hit ? [hit.path] : []);
    anchor.current = hit ? entries.findIndex((entry) => entry.path === hit.path) : 0;
  }

  function chain(path: string) {
    const norm = path.replace(/\//g, "\\");
    const match = norm.match(/^([A-Za-z]:\\)(.*)$/);
    if (!match) return [norm];
    const drive = match[1];
    const rest = match[2].replace(/\\$/, "");
    const out = [drive];
    let acc = drive;
    for (const part of rest ? rest.split("\\") : []) {
      acc = acc.endsWith("\\") ? `${acc}${part}` : `${acc}\\${part}`;
      out.push(acc);
    }
    return out;
  }

  async function reveal(path: string) {
    const steps = chain(path);
    const found: Record<string, Entry[]> = {};
    for (const step of steps) {
      try {
        const view = await listDir(step);
        found[view.path] = view.entries.filter((entry) => entry.kind === "dir");
      } catch {
        break;
      }
    }
    setChildren((prev) => ({ ...prev, ...found }));
    setExpanded((prev) => {
      const next = new Set(prev);
      next.add(COMPUTER);
      for (const step of steps) next.add(step);
      return next;
    });
  }

  async function openPath(path: string, base = config) {
    const view = await openRoot(path);
    thumbs.current = {};
    sharpBest.current = {};
    queuedFast.current.clear();
    queuedSharp.current.clear();
    fastJobs.current = [];
    sharpJobs.current = [];
    setRoot(view.path);
    setCurrent(view.path);
    rememberDirs(view);
    showMedia(view.entries, view.focus);
    setViewer(false);
    setEditing(false);
    setPlaying(false);
    pushTrail(view.path);
    await reveal(view.path);
    const next = { ...base, lastFolder: view.path };
    setConfig(next);
    await saveConfig(next);
  }
  openPathRef.current = (path) => {
    void openPath(path).catch((error: unknown) => setToast(String(error)));
  };

  useEffect(() => {
    let live = true;
    void (async () => {
      const loaded = await loadConfig().catch(() => EMPTY_CONFIG);
      if (!live) return;
      setLang(loaded.language ?? "auto");
      setConfig(loaded);
      const found = await listDrives().catch(() => [] as Entry[]);
      if (!live) return;
      setDrives(found);
      void quickAccess().then((list) => live && setQuick(list)).catch(() => {});
      const launch = await launchArgs().catch(() => ({ path: null, edit: false }));
      const asked = launch.path;
      const home = await userFolder().catch(() => null);
      const start = asked || home;
      if (!start || !live) return;
      try {
        const view = await openRoot(start);
        if (!live) return;
        setRoot(view.path);
        setCurrent(view.path);
        setChildren({ [view.path]: view.entries.filter((entry) => entry.kind === "dir") });
        const firstPhoto = view.entries.find(isMedia);
        setFiles(view.entries);
        setFocus(view.focus ?? firstPhoto?.path ?? view.entries[0]?.path ?? null);
        setSelected(view.focus ? [view.focus] : firstPhoto ? [firstPhoto.path] : view.entries[0] ? [view.entries[0].path] : []);
        // «Editar en PhotoVisor» desde el estudio: entra directo al editor con esa foto
        if (launch.edit && view.focus && view.entries.some((entry) => entry.path === view.focus && entry.kind === "image")) {
          setEditorStart({});
          setEditing(true);
        }
        const next = { ...loaded, lastFolder: view.path };
        setConfig(next);
        await saveConfig(next);
        const steps = chain(view.path);
        const kids: Record<string, Entry[]> = { [view.path]: view.entries.filter((entry) => entry.kind === "dir") };
        for (const step of steps) {
          if (step === view.path) continue;
          try {
            const listed = await listDir(step);
            kids[listed.path] = listed.entries.filter((entry) => entry.kind === "dir");
          } catch {
            break;
          }
        }
        if (!live) return;
        setChildren((prev) => ({ ...prev, ...kids }));
        setExpanded(new Set([COMPUTER, ...steps]));
        pushTrail(view.path);
      } catch {
        if (live) setToast(t("No se pudo abrir la carpeta."));
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  // el estudio (aplicación amiga): si está en el PC se ofrece «Abrir en el estudio»
  const [studioHere, setStudioHere] = useState(false);
  useEffect(() => {
    const check = () => void studioInfo().then((info) => setStudioHere(info.installed)).catch(() => setStudioHere(false));
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, []);

  // otra copia de PhotoVisor se abrió con un archivo (p. ej. desde el estudio): se abre aquí
  const openArgsRef = useRef<(args: { path: string | null; edit: boolean }) => void>(() => {});
  openArgsRef.current = (args) => {
    if (!args.path) return;
    if (editing && editorDirty) {
      setToast(t("Guarda o descarta la edición actual para abrir la foto que llegó del estudio."));
      return;
    }
    void openPath(args.path)
      .then(() => {
        if (args.edit) {
          setEditorStart({});
          setEditing(true);
        }
      })
      .catch((error: unknown) => setToast(String(error)));
  };
  useEffect(() => {
    let off: (() => void) | undefined;
    void listen<{ path: string | null; edit: boolean }>("open-args", (event) => openArgsRef.current(event.payload)).then((fn) => {
      off = fn;
    });
    return () => off?.();
  }, []);

  async function openInStudio() {
    const entry = shown.find((item) => item.path === focus);
    if (entry?.kind !== "image") {
      setToast(t("Elige una foto para abrirla en el estudio."));
      return;
    }
    try {
      await openInStudioApi(entry.path);
      setToast(t("Abriendo el Studio con esta foto…"));
    } catch (error) {
      setToast(String(error instanceof Error ? error.message : error));
    }
  }

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop" && event.payload.paths[0]) {
          openPathRef.current(event.payload.paths[0]);
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => unlisten?.();
  }, []);

  currentRef.current = current;

  // valoración y etiqueta de la carpeta abierta
  useEffect(() => {
    if (!current || current === COMPUTER) {
      setMeta({});
      return;
    }
    let live = true;
    void catalogFolder(current)
      .then((found) => live && setMeta(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [current, files]);

  // si cambian los archivos de la carpeta desde fuera (fotos nuevas, borradas), la lista se actualiza sola
  useEffect(() => {
    if (current && current !== COMPUTER) void watchFolder(current).catch(() => {});
  }, [current]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<string>("folder-changed", (event) => {
      if (event.payload === currentRef.current) void quietRefresh();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  const filtering = filterRating > 0 || filterLabel !== "";
  const shown = useMemo(() => {
    const dirs = sortEntries(files.filter((entry) => entry.kind === "dir"), sortKey, sortDir);
    const keep = (entry: Entry) => {
      const m = meta[entry.path];
      return (m?.rating ?? 0) >= filterRating && (!filterLabel || m?.label === filterLabel);
    };
    const media = sortEntries(files.filter((entry) => entry.kind !== "dir" && keep(entry)), sortKey, sortDir);
    return [...dirs, ...media];
  }, [files, sortKey, sortDir, meta, filterRating, filterLabel]);
  const photos = useMemo(() => shown.filter(isMedia), [shown]);
  const metrics = VIEW[iconSize];

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth - 28;
      setColumns(Math.max(1, Math.floor((width + metrics.gap) / (metrics.cell + metrics.gap))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [root, metrics.cell, metrics.gap]);

  useEffect(() => {
    const entry = files.find((item) => item.path === focus);
    if (!focus || !entry || entry.kind === "dir") {
      setInfo(null);
      return;
    }
    let live = true;
    fileInfo(focus)
      .then((next) => {
        if (live) setInfo(next);
      })
      .catch(() => {
        if (live) setInfo(null);
      });
    return () => {
      live = false;
    };
  }, [focus, files]);

  useEffect(() => {
    const entry = files.find((item) => item.path === focus);
    if (!focus || !entry || entry.kind !== "image") {
      setExif(null);
      return;
    }
    let live = true;
    fileExif(focus)
      .then((next) => {
        if (live) setExif(next);
      })
      .catch(() => {
        if (live) setExif(null);
      });
    return () => {
      live = false;
    };
  }, [focus, files]);

  async function removeGps() {
    if (!focus) return;
    try {
      const report = await stripGps([focus]);
      setToast(report.done.length > 0 ? t("Ubicación quitada del archivo.") : report.errors[0] ?? t("Esta foto no tenía ubicación."));
      setExif(await fileExif(focus));
    } catch (error) {
      setToast(String(error));
    }
  }

  function nextDupGroup() {
    if (!dupes) return;
    if (dupIdx + 1 < dupes.length) setDupIdx(dupIdx + 1);
    else setDupes(null);
  }

  async function trashDupGroup() {
    if (!dupes || !dupes[dupIdx]) return;
    const paths = dupes[dupIdx].filter((path) => dupPick[path]);
    if (paths.length > 0) await remove(false, paths);
    nextDupGroup();
  }

  useEffect(() => {
    setDupCount(null);
  }, [current]);

  function toggleTools() {
    setToolsOpen((value) => {
      try {
        localStorage.setItem("pv.tools", value ? "0" : "1");
      } catch {
        /* sin almacenamiento: queda solo en esta sesión */
      }
      return !value;
    });
  }

  function updateConfig(patch: Partial<Config>) {
    const next = { ...config, ...patch };
    setConfig(next);
    void saveConfig(next);
  }

  async function scanDuplicates() {
    if (!current || dupBusy) return;
    setDupBusy(true);
    setDupCount(null);
    try {
      const groups = await findSimilar(current, config.dupMaxDist);
      // Marcadas = las que van a la papelera. Si el grupo mezcla nombres con "(N)" y sin él, se marcan las que
      // chocaron de nombre; si no, se conserva la más pesada y se marcan las demás.
      const sizeOf = (path: string) => files.find((item) => item.path === path)?.size ?? 0;
      const pick: Record<string, boolean> = {};
      for (const group of groups) {
        const copies = group.filter(isCopyName);
        if (copies.length > 0 && copies.length < group.length) {
          for (const path of group) pick[path] = copies.includes(path);
        } else {
          const keep = group.reduce((best, path) => (sizeOf(path) > sizeOf(best) ? path : best), group[0]);
          for (const path of group) pick[path] = path !== keep;
        }
      }
      setDupPick(pick);
      setDupIdx(0);
      setDupCount(groups.length);
      setDupes(groups);
    } catch (error) {
      setToast(String(error) === "cancelado" ? t("Búsqueda de duplicados cancelada.") : String(error));
    } finally {
      setDupBusy(false);
    }
  }

  useEffect(() => {
    if (!focus || viewer) return;
    const node = document.querySelector(`[data-path="${CSS.escape(focus)}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [focus, viewer, files]);

  useEffect(() => {
    const entry = files.find((item) => item.path === focus);
    if (!entry) return;
    requestThumb(entry, ICON_EDGE[iconSize]);
    requestThumb(entry, previewBucket(previewH));
  }, [focus, files, iconSize, previewH]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  function targets() {
    if (viewer && focus) return [focus];
    if (selected.length > 0) return selected;
    return focus ? [focus] : [];
  }

  /** Actualiza la lista sin tocar la selección ni la foto abierta (cambios hechos fuera del programa). */
  async function quietRefresh() {
    const folder = currentRef.current;
    if (!folder || folder === COMPUTER) return;
    try {
      const view = await listDir(folder);
      if (currentRef.current !== folder) return;
      rememberDirs(view);
      setFiles(view.entries);
      setSelected((prev) => prev.filter((path) => view.entries.some((entry) => entry.path === path)));
      setFocus((prev) => (prev && view.entries.some((entry) => entry.path === prev) ? prev : null));
    } catch {
      // la carpeta puede haber desaparecido: la próxima acción lo avisa
    }
  }

  /** Botón refrescar (F5): vuelve a leer la carpeta (o las unidades en «Este equipo») y sus subcarpetas en el árbol. */
  async function refreshList() {
    const folder = currentRef.current;
    if (!folder || refreshing) return;
    setRefreshing(true);
    try {
      const view = await listDir(folder);
      if (currentRef.current !== folder) return;
      rememberDirs(view);
      setFiles(view.entries);
      setSelected((prev) => prev.filter((path) => view.entries.some((entry) => entry.path === path)));
      setFocus((prev) => (prev && view.entries.some((entry) => entry.path === prev) ? prev : null));
    } catch (error) {
      setToast(String(error));
    } finally {
      // un mínimo de giro para que se note que pasó algo aunque la lista no cambie
      window.setTimeout(() => setRefreshing(false), 350);
    }
  }

  /** Valoración y/o etiqueta de las fotos seleccionadas (o de la abierta en el visor). */
  async function applyMeta(patch: { rating?: number; label?: string }) {
    const paths = targets().filter((path) => files.find((entry) => entry.path === path)?.kind !== "dir");
    if (paths.length === 0 || !current || current === COMPUTER) return;
    setMeta((prev) => {
      const next = { ...prev };
      for (const path of paths) {
        const old = next[path] ?? { rating: 0, label: "" };
        const merged = { rating: patch.rating ?? old.rating, label: patch.label ?? old.label };
        if (!merged.rating && !merged.label) delete next[path];
        else next[path] = merged;
      }
      return next;
    });
    try {
      await catalogSet(paths, patch.rating ?? null, patch.label ?? null);
    } catch (error) {
      setToast(String(error));
    }
  }

  async function refresh(folder: string, keep: string[], indexHint: number) {
    const view = await listDir(folder);
    rememberDirs(view);
    const entries = view.entries;
    setFiles(entries);
    const still = keep.filter((path) => entries.some((entry) => entry.path === path));
    const hinted = entries[Math.min(Math.max(indexHint, 0), entries.length - 1)] ?? null;
    const next = still[0] ?? hinted?.path ?? null;
    setFocus(next);
    setSelected(still.length > 0 ? still : next ? [next] : []);
  }

  async function runTransform(op: "left" | "right" | "flipv" | "fliph", only?: string[]) {
    const paths = (only ?? targets()).filter((path) => files.find((entry) => entry.path === path)?.kind !== "dir");
    if (paths.length === 0 || busy || !current) return;
    setBusy(true);
    try {
      const report = await transform(paths, op);
      await refresh(current, paths, files.findIndex((entry) => entry.path === paths[0]));
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setToast(summary(report));
    } catch (error) {
      setToast(String(error));
    } finally {
      setBusy(false);
    }
  }

  /** Doble clic / Enter: carpeta → entra; foto o video → visor; otro archivo → programa de Windows. */
  function openEntry(entry: Entry) {
    if (entry.kind === "dir") {
      void openInTree(entry.path);
      return;
    }
    if (entry.kind === "file") {
      openExternal(entry.path).catch((error) => setToast(String(error)));
      return;
    }
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setViewer(true);
  }

  async function remove(permanent: boolean, paths: string[]) {
    if (paths.length === 0 || busy || !current || current === COMPUTER) return;
    // Una carpeta puede tener cosas que no se ven (otros archivos, subcarpetas): avisar antes de mandarla a la papelera.
    const full = files.filter((entry) => paths.includes(entry.path) && entry.kind === "dir" && folderCount(entry) > 0);
    if (full.length > 0) {
      const detail = full.map((entry) => `• ${entry.name}: ${folderSummary(entry)}`).join("\n");
      const yes = await ask(t("Estas carpetas tienen contenido:\n\n{detail}\n\n¿Las envío igual a la papelera?", { detail }), {
        title: t("Eliminar carpeta con contenido"),
        kind: "warning",
        okLabel: t("Enviar a la papelera"),
        cancelLabel: t("Cancelar"),
      });
      if (!yes) return;
    }
    const index = shown.findIndex((entry) => entry.path === paths[0]);
    setBusy(true);
    try {
      const report = permanent ? await deletePermanent(paths) : await recycle(paths);
      const view = await listDir(current);
      rememberDirs(view);
      const entries = view.entries;
      const next = entries[Math.min(index, Math.max(entries.length - 1, 0))] ?? null;
      setFiles(entries);
      setFocus(next?.path ?? null);
      setSelected(next ? [next.path] : []);
      if (!next) setViewer(false);
      setToast(summary(report));
    } catch (error) {
      setToast(String(error));
    } finally {
      setBusy(false);
    }
  }

  function move(delta: number, extend: boolean) {
    const list = viewer ? photos : shown;
    if (list.length === 0) return;
    const currentIndex = Math.max(0, list.findIndex((entry) => entry.path === focus));
    const next = Math.min(list.length - 1, Math.max(0, currentIndex + delta));
    const path = list[next].path;
    setFocus(path);
    if (extend) {
      const start = Math.min(anchor.current, next);
      const end = Math.max(anchor.current, next);
      setSelected(list.slice(start, end + 1).map((entry) => entry.path));
    } else {
      anchor.current = next;
      setSelected([path]);
    }
    if (viewer) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  }

  function changeZoom(next: number) {
    const clamped = Math.min(6, Math.max(1, next));
    setZoom(clamped);
    if (clamped <= 1.001) setPan({ x: 0, y: 0 });
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "F5") {
        // F5 del WebView recarga la app entera (y perdería lo abierto en el editor): aquí solo refresca la lista.
        event.preventDefault();
        if (!editing && !viewer) void refreshList();
        return;
      }
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "?" && !editing && !renamingRef.current) {
        event.preventDefault();
        setKeysOpen(true);
        return;
      }
      if (confirmDiscard) {
        if (event.key === "Escape") setConfirmDiscard(false);
        return;
      }
      if (editing || renamingRef.current) return;
      // El comparador y el modo Seleccionar manejan sus propias teclas.
      if (compareFiles || cullItems) return;
      if (confirmPaths) {
        if (event.key === "Escape") setConfirmPaths(null);
        return;
      }
      const ctrl = event.ctrlKey || event.metaKey;
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        void travel(-1);
        return;
      }
      if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        void travel(1);
        return;
      }
      if (!ctrl && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        openCull();
        return;
      }
      if (!ctrl && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "c" && !viewer) {
        event.preventDefault();
        openCompare();
        return;
      }
      if (ctrl && event.shiftKey && event.key.toLowerCase() === "n" && !viewer) {
        event.preventDefault();
        void newFolder();
        return;
      }
      if (ctrl && event.key.toLowerCase() === "a" && !viewer) {
        event.preventDefault();
        selectAll();
        return;
      }
      if (ctrl && event.key.toLowerCase() === "c") {
        event.preventDefault();
        copySelection(false);
        return;
      }
      if (ctrl && event.key.toLowerCase() === "x") {
        event.preventDefault();
        copySelection(true);
        return;
      }
      if (ctrl && event.key.toLowerCase() === "v") {
        event.preventDefault();
        void doPaste();
        return;
      }
      if (viewer && event.key === " " && !ctrl && !event.altKey) {
        event.preventDefault();
        setPlaying((value) => !value);
        return;
      }
      if (ctrl && event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        void runTransform("fliph");
        return;
      }
      if (ctrl && event.key === "ArrowUp") {
        event.preventDefault();
        void runTransform("flipv");
        return;
      }
      if (ctrl && event.key === "ArrowLeft") {
        event.preventDefault();
        void runTransform("left");
        return;
      }
      if (ctrl && event.key === "ArrowRight") {
        event.preventDefault();
        void runTransform("right");
        return;
      }
      if (event.key === "Delete" && event.shiftKey) {
        event.preventDefault();
        const paths = targets();
        if (paths.length === 0) return;
        if (config.shiftDeleteWithoutAsking) void remove(true, paths);
        else {
          setRemember(false);
          setConfirmPaths(paths);
        }
        return;
      }
      if (event.key === "Delete") {
        event.preventDefault();
        void remove(false, targets());
        return;
      }
        if (viewer) {
        if (event.key === "Escape") {
          if (playing) setPlaying(false);
          else setViewer(false);
        }
        if (event.key === "ArrowLeft" && !ctrl) {
          event.preventDefault();
          move(-1, false);
        }
        if (event.key === "ArrowRight" && !ctrl) {
          event.preventDefault();
          move(1, false);
        }
        if (event.key === "ArrowUp" && !ctrl) {
          event.preventDefault();
          if (zoom <= 1.001) changeZoom(zoom * 1.25);
          else setPan((pos) => ({ ...pos, y: pos.y + 80 }));
        }
        if (event.key === "ArrowDown" && !ctrl) {
          event.preventDefault();
          if (zoom <= 1.001) changeZoom(zoom / 1.25);
          else setPan((pos) => ({ ...pos, y: pos.y - 80 }));
        }
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        move(-1, event.shiftKey);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        move(1, event.shiftKey);
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        move(-columns, event.shiftKey);
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        move(columns, event.shiftKey);
      }
      if (event.key === "F2" && focus && !viewer) {
        event.preventDefault();
        const entry = shown.find((item) => item.path === focus);
        if (entry) startRename(entry);
      }
      if (event.key === "Enter" && focus) {
        const entry = shown.find((item) => item.path === focus);
        if (entry) openEntry(entry);
      }
      if ((event.key === "e" || event.key === "E") && !event.ctrlKey && !event.altKey) {
        const entry = shown.find((item) => item.path === focus);
        if (entry?.kind === "image" || entry?.kind === "video") {
          event.preventDefault();
          setEditing(true);
        }
      }
      if (event.altKey && event.key === "ArrowUp") {
        event.preventDefault();
        void goUp();
      }
      if (!editing && !ctrl && !event.altKey && !event.shiftKey && /^[0-9]$/.test(event.key)) {
        const n = Number(event.key);
        if (n <= 5) {
          event.preventDefault();
          void applyMeta({ rating: n });
        } else {
          const label = LABELS.find((item) => item.key === event.key);
          if (label) {
            event.preventDefault();
            void applyMeta({ label: meta[focus ?? ""]?.label === label.id ? "" : label.id });
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Crea «Nueva carpeta» aquí y deja su nombre listo para escribir. */
  async function newFolder() {
    if (!current || current === COMPUTER || busy) return;
    try {
      const path = await createFolder(current);
      await refresh(current, [path], 0);
      const name = path.split(/[\\/]/).pop() ?? t("Nueva carpeta");
      startRename({ path, name } as Entry);
    } catch (error) {
      setToast(String(error));
    }
  }

  const [menu, setMenu] = useState<{ x: number; y: number; entry: Entry | null } | null>(null);

  function openMenu(event: MouseEvent, entry: Entry | null) {
    event.preventDefault();
    if (entry && !selected.includes(entry.path)) {
      setSelected([entry.path]);
      setFocus(entry.path);
    }
    setMenu({ x: event.clientX, y: event.clientY, entry });
  }

  async function revealSelected() {
    const path = menu?.entry?.path ?? targets()[0] ?? current;
    if (!path || path === COMPUTER) return;
    try {
      await revealInExplorer(path);
    } catch (error) {
      setToast(String(error));
    }
  }

  async function copyPathText() {
    const paths = menu?.entry ? targets() : current && current !== COMPUTER ? [current] : [];
    if (paths.length === 0) return;
    try {
      await navigator.clipboard.writeText(paths.join("\n"));
      setToast(tn(paths.length, "Ruta copiada.", "{n} rutas copiadas."));
    } catch {
      setToast(t("No se pudo copiar la ruta."));
    }
  }

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);

  function startRename(entry: Entry) {
    renamingRef.current = entry.path;
    setRenaming(entry.path);
    setDraft(entry.name);
    setFocus(entry.path);
    setSelected([entry.path]);
  }

  async function commitRename() {
    const path = renamingRef.current;
    if (!path) return;
    renamingRef.current = null;
    setRenaming(null);
    const name = draft.trim();
    const currentName = path.split(/[\\/]/).pop() ?? "";
    if (!name || name === currentName || !current) return;
    try {
      const saved = await renameFile(path, name);
      await refresh(current, [saved], 0);
      setFocus(saved);
      setSelected([saved]);
    } catch (error) {
      setToast(String(error));
    }
  }

  function cancelRename() {
    renamingRef.current = null;
    setRenaming(null);
  }

  async function chooseFolder() {
    const selected = await open({ directory: true, multiple: false, title: t("Abrir carpeta") });
    if (typeof selected === "string") openPathRef.current(selected);
  }

  function requestCloseEditor() {
    if (confirmDiscard) {
      setConfirmDiscard(false);
      return;
    }
    if (!editorDirty || config.discardEditWithoutAsking) {
      setEditing(false);
      setEditorDirty(false);
      return;
    }
    setForgetDiscard(false);
    setConfirmDiscard(true);
  }

  async function goUp() {
    if (!current || current === COMPUTER) return;
    try {
      const result = await goUpApi(current);
      setViewer(false);
      setEditing(false);
      if (result.computer || !result.folder) {
        setCurrent(COMPUTER);
        setFiles([]);
        setFocus(null);
        setSelected([]);
        setExpanded((prev) => new Set(prev).add(COMPUTER));
        parkTrail();
        return;
      }
      setRoot(result.folder.path);
      setCurrent(result.folder.path);
      pushTrail(result.folder.path);
      setExpanded((prev) => new Set(prev).add(COMPUTER).add(result.folder!.path));
      rememberDirs(result.folder);
      showMedia(result.folder.entries, null);
      const next = { ...config, lastFolder: result.folder.path };
      setConfig(next);
      await saveConfig(next);
    } catch (error) {
      setToast(String(error));
    }
  }

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  function openEditor() {
    const entry = shown.find((item) => item.path === focus);
    if (entry?.kind !== "image" && entry?.kind !== "video") return;
    setEditorDirty(false);
    setEditorStart({});
    setEditing(true);
  }

  // Al entrar a un editor, el video de la vista previa o del visor queda montado detrás:
  // pausarlo para que no siga sonando.
  useEffect(() => {
    if (!editing) return;
    document.querySelectorAll("video").forEach((video) => {
      if (!video.closest(".editor")) video.pause();
    });
  }, [editing]);

  useEffect(() => {
    setEditBase(editing && focused ? mediaUrl(focused.path, focused.modifiedMs) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  /** Look desde el visor: se ve primero como vista previa y solo aquí se escribe el archivo. */
  async function applyLookToFile(preset: Preset, amount: number, mode: "copy" | "replace") {
    if (!focus || !current) return;
    const entry = files.find((item) => item.path === focus);
    try {
      const blob = await renderLookBlob(mediaUrl(focus, entry?.modifiedMs ?? Date.now()), preset, amount);
      const format = /\.jpe?g$/i.test(focus) ? "jpeg" : /\.webp$/i.test(focus) ? "webp" : /\.avif$/i.test(focus) ? "avif" : "png";
      const dataB64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      const saved = await saveEdit(focus, dataB64, mode, format);
      const view = await listDir(current);
      rememberDirs(view);
      setFiles(view.entries);
      setFocus(saved);
      setSelected([saved]);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setToast(mode === "replace" ? t("Look «{look}» aplicado a la foto.", { look: preset.label }) : t("Copia con el look «{look}» guardada.", { look: preset.label }));
    } catch (error) {
      setToast(String(error));
    }
  }

  async function onEditorSave(blob: Blob, _pin: boolean, mode: "copy" | "replace", format: "png" | "jpeg" | "webp" | "avif" = "png") {
    if (!focus || !current) return;
    const dataB64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    const saved = await saveEdit(focus, dataB64, mode, format);
    const view = await listDir(current);
    rememberDirs(view);
    setFiles(view.entries);
    // Lo guardado pasa a ser la nueva base: el editor se reabre limpio sobre ese resultado
    // (sin trazos, ajustes ni capas de antes), igual que si salieras y volvieras a entrar.
    const entry = view.entries.find((item) => item.path === saved);
    setFocus(saved);
    setSelected([saved]);
    setEditBase(mediaUrl(saved, entry?.modifiedMs ?? Date.now()));
    setEditorDirty(false);
    setEditorKey((value) => value + 1);
    setToast(mode === "replace" ? t("Imagen guardada. Sigues editando sobre el resultado.") : t("Copia guardada. Sigues editando sobre la copia."));
  }

  function pushTrail(path: string) {
    if (!path || path === COMPUTER) return;
    const list = trail.current.slice(0, trailAt.current + 1);
    if (list[list.length - 1] !== path) list.push(path);
    trail.current = list.slice(-40);
    trailAt.current = trail.current.length - 1;
    setTrailMark({ at: trailAt.current, len: trail.current.length });
  }

  function parkTrail() {
    trailAt.current = trail.current.length;
    setTrailMark({ at: trailAt.current, len: trail.current.length });
  }

  async function travel(delta: number) {
    const next = trailAt.current + delta;
    if (next < 0 || next >= trail.current.length) return;
    trailAt.current = next;
    setTrailMark({ at: trailAt.current, len: trail.current.length });
    await openInTree(trail.current[next], false);
  }

  function copySelection(cut: boolean) {
    const paths = targets();
    if (paths.length === 0) {
      setToast(t("No hay nada seleccionado."));
      return;
    }
    setClip({ paths, cut });
    setToast(cut ? tn(paths.length, "Listo para mover.", "{n} listos para mover.") : tn(paths.length, "Copiado.", "{n} copiados."));
  }

  async function doPaste() {
    if (!clip || !current || current === COMPUTER || busy) return;
    setBusy(true);
    try {
      const report = await pasteFiles(current, clip.paths, clip.cut);
      if (clip.cut) setClip(null);
      await refresh(current, report.done, 0);
      if (report.done.length > 0) {
        setSelected(report.done);
        setFocus(report.done[0]);
      }
      setToast(summary(report));
    } catch (error) {
      setToast(String(error));
    } finally {
      setBusy(false);
    }
  }

  /** Mueve lo indicado a `dest` (arrastrar y soltar, o «Mover a…»). */
  async function moveInto(dest: string, paths: string[]) {
    if (!current || current === COMPUTER || busy) return;
    const list = paths.filter((path) => path !== dest);
    if (list.length === 0) return;
    setBusy(true);
    try {
      const report = await moveTo(dest, list);
      await refresh(current, [], 0);
      try {
        rememberDirs(await listDir(dest));
      } catch {
        /* el destino puede no estar a la vista */
      }
      const name = dest.split(/[\\/]/).filter(Boolean).pop() ?? dest;
      const n = report.done.length;
      const parts: string[] = [];
      if (n > 0) parts.push(tn(n, "{n} movido a «{name}».", "{n} movidos a «{name}».", { name }));
      if (report.skipped.length > 0) parts.push(report.skipped.length === 1 && n === 0 ? t("Ya estaba en esa carpeta.") : tn(report.skipped.length, "{n} ya estaba ahí.", "{n} ya estaban ahí."));
      if (report.errors.length > 0) parts.push(report.errors[0]);
      setToast(parts.join(" ") || t("Sin cambios"));
    } catch (error) {
      setToast(String(error));
    } finally {
      setBusy(false);
    }
  }

  /** Elige la carpeta de destino con el selector de Windows y mueve ahí lo seleccionado. */
  async function pickMoveDest() {
    const paths = targets();
    if (paths.length === 0 || !current || current === COMPUTER || busy) return;
    const dest = await open({ directory: true, multiple: false, title: t("Mover a…"), defaultPath: current });
    if (typeof dest === "string") await moveInto(dest, paths);
  }

  function selectAll() {
    if (shown.length === 0) return;
    setSelected(shown.map((entry) => entry.path));
    setFocus((current) => current ?? shown[0].path);
    anchor.current = 0;
    setToast(t("{n} seleccionados. Supr los manda a la papelera.", { n: shown.length }));
  }

  function selectType(ext: string) {
    const paths = shown.filter((entry) => (fileExt(entry.name) || entry.kind) === ext).map((entry) => entry.path);
    setSelected(paths);
    setFocus(paths[0] ?? null);
  }

  function openCull() {
    if (!current || current === COMPUTER) return;
    if (photos.length === 0) {
      setToast(t("No hay fotos ni videos para seleccionar en esta carpeta."));
      return;
    }
    setPlaying(false);
    setViewer(false);
    // Lista fija mientras se elige: si hay un filtro por color, marcar no debe mover las fotos.
    setCullItems(photos);
  }

  /** Pone la misma etiqueta a varias rutas ("" la quita). La usa el modo Seleccionar. */
  async function setLabelOf(paths: string[], label: string) {
    setMeta((prev) => {
      const next = { ...prev };
      for (const path of paths) {
        const merged = { rating: next[path]?.rating ?? 0, label };
        if (!merged.rating && !merged.label) delete next[path];
        else next[path] = merged;
      }
      return next;
    });
    try {
      await catalogSet(paths, null, label);
    } catch (error) {
      setToast(String(error));
    }
  }

  async function trashCulled(paths: string[]) {
    const yes = await ask(tn(paths.length, "¿Envío la foto descartada a la papelera? Se puede recuperar desde la papelera de Windows.", "¿Envío las {n} fotos descartadas a la papelera? Se pueden recuperar desde la papelera de Windows."), {
      title: t("Descartadas a la papelera"),
      kind: "warning",
      okLabel: t("Enviar a la papelera"),
      cancelLabel: t("Cancelar"),
    });
    if (!yes) return;
    await remove(false, paths);
    setCullItems(null);
  }

  async function moveKept(paths: string[], pick: boolean) {
    if (!current || current === COMPUTER) return;
    if (pick) {
      const dest = await open({ directory: true, multiple: false, title: t("Mover las {n} elegidas a…", { n: paths.length }), defaultPath: current });
      if (typeof dest !== "string") return;
      setCullItems(null);
      await moveInto(dest, paths);
      return;
    }
    try {
      let dest = files.find((entry) => entry.kind === "dir" && entry.name.toLowerCase() === "elegidas")?.path;
      if (!dest) dest = await renameFile(await createFolder(current), "elegidas");
      setCullItems(null);
      await moveInto(dest, paths);
    } catch (error) {
      setToast(String(error));
    }
  }

  function openCompare() {
    const images = shown.filter((entry) => selected.includes(entry.path) && entry.kind === "image");
    if (images.length < 2) {
      setToast(t("Selecciona entre 2 y 4 fotos para comparar."));
      return;
    }
    if (images.length > COMPARE_MAX) setToast(t("Se comparan las primeras {max} de las {n} elegidas.", { max: COMPARE_MAX, n: images.length }));
    setPlaying(false);
    setViewer(false);
    setCompareFiles(images.slice(0, COMPARE_MAX));
  }

  async function trashFromCompare(paths: string[]) {
    await remove(false, paths);
    setCompareFiles((list) => {
      const rest = (list ?? []).filter((entry) => !paths.includes(entry.path));
      return rest.length >= 2 ? rest : null;
    });
  }

  async function openInTree(path: string, record = true) {
    if (path === COMPUTER) {
      setCurrent(COMPUTER);
      setFiles(drives);
      setFocus(null);
      setSelected([]);
      setExpanded((prev) => new Set(prev).add(COMPUTER));
      setViewer(false);
      parkTrail();
      return;
    }
    try {
      const view = await listDir(path);
      setRoot(view.path);
      setCurrent(view.path);
      rememberDirs(view);
      showMedia(view.entries, null);
      setExpanded((prev) => new Set(prev).add(COMPUTER).add(view.path));
      setViewer(false);
      const next = { ...config, lastFolder: view.path };
      setConfig(next);
      await saveConfig(next);
      if (record) pushTrail(view.path);
    } catch (error) {
      setToast(String(error));
    }
  }

  async function toggleTree(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (path === COMPUTER || path in children) return;
    try {
      const view = await listDir(path);
      rememberDirs(view);
    } catch (error) {
      setToast(String(error));
    }
  }

  // Peso de la caché: se mide al abrir Configuración.
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  useEffect(() => {
    if (!settingsOpen) return;
    setCacheBytes(null);
    void cacheSize().then(setCacheBytes).catch(() => setCacheBytes(null));
  }, [settingsOpen]);

  async function emptyCache() {
    setCacheBusy(true);
    try {
      const done = await cacheClear();
      setCacheBytes(done.left);
      setToast(done.removed > 0 ? t("Caché vaciada: {size} liberados.", { size: formatBig(done.freed) }) : t("La caché ya estaba vacía."));
    } catch (error) {
      setToast(String(error));
    } finally {
      setCacheBusy(false);
    }
  }

  async function setFolderPreviews(value: boolean) {
    const next = { ...config, folderPreviews: value };
    setConfig(next);
    try {
      await saveConfig(next);
      await refreshList();
    } catch (error) {
      setToast(String(error));
    }
  }

  async function setFilmstrip(value: boolean) {
    const next = { ...config, filmstrip: value };
    setConfig(next);
    try {
      await saveConfig(next);
    } catch (error) {
      setToast(String(error));
    }
  }

  useEffect(() => {
    if (!viewer || !playing) return;
    const timer = window.setTimeout(() => {
      const images = shown.filter((entry) => entry.kind === "image");
      if (images.length < 2) {
        setPlaying(false);
        return;
      }
      const index = images.findIndex((entry) => entry.path === focus);
      const next = images[(index + 1 + images.length) % images.length];
      const at = shown.findIndex((entry) => entry.path === next.path);
      anchor.current = at;
      setFocus(next.path);
      setSelected([next.path]);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [viewer, playing, focus, shown]);

  const focused = shown.find((entry) => entry.path === focus) ?? null;
  const selectedImages = shown.filter((entry) => entry.kind === "image" && selected.includes(entry.path)).length;
  const typeNames = [...new Set(photos.map((entry) => fileExt(entry.name) || entry.kind))].sort();
  const rows = Math.ceil(shown.length / columns);

  useEffect(() => {
    if (previewMode !== "ratio" || !info?.width || !info.height) return;
    const imageH = (sideW - 24) * (info.height / info.width);
    const next = Math.min(window.innerHeight - 140, Math.max(180, Math.round(imageH + 92)));
    setPreviewH(next);
  }, [previewMode, info, sideW]);

  function dragSide(event: ReactPointerEvent) {
    event.preventDefault();
    const startX = event.clientX;
    const startW = sideW;
    const move = (e: PointerEvent) => {
      const max = Math.max(240, window.innerWidth - 320);
      setSideW(Math.min(max, Math.max(200, startW + e.clientX - startX)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function dragPreview(event: ReactPointerEvent) {
    event.preventDefault();
    const startY = event.clientY;
    const startH = previewH;
    const move = (e: PointerEvent) => {
      const max = Math.max(180, window.innerHeight - 140);
      setPreviewH(Math.min(max, Math.max(140, startH + startY - e.clientY)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  return (
    <div className="shell">
      {foldersOpen ? (
      <aside className="side" style={{ width: sideW }}>
        <div className="side-tools">
          <button className="icon-btn" title={t("Ocultar carpetas")} aria-label={t("Ocultar carpetas")} onClick={() => setFoldersOpen(false)}>
            <PanelGlyph open />
          </button>
          <button className="icon-btn" title={t("Subir (Alt+↑)")} aria-label={t("Subir")} onClick={() => void goUp()}>
            <UpGlyph />
          </button>
          <button className="icon-btn" title={t("Atrás (Alt+←)")} aria-label={t("Atrás")} disabled={trailMark.at <= 0} onClick={() => void travel(-1)}>
            <ChevronGlyph dir="left" />
          </button>
          <button className="icon-btn" title={t("Adelante (Alt+→)")} aria-label={t("Adelante")} disabled={trailMark.at < 0 || trailMark.at >= trailMark.len - 1} onClick={() => void travel(1)}>
            <ChevronGlyph dir="right" />
          </button>
          <button className="icon-btn gold" title={t("Abrir carpeta")} aria-label={t("Abrir carpeta")} onClick={() => void chooseFolder()}>
            <FolderGlyph />
          </button>
          <div className="seg" role="group" aria-label={t("Ver carpetas")}>
            <button className={folderView === "list" ? "on" : ""} title={t("Carpetas en lista")} aria-label={t("Carpetas en lista")} onClick={() => setFolderView("list")}>
              <LinesGlyph />
            </button>
            <button className={folderView === "grid" ? "on" : ""} title={t("Carpetas en grilla")} aria-label={t("Carpetas en grilla")} onClick={() => setFolderView("grid")}>
              <GridGlyph />
            </button>
          </div>
        </div>
        {folderView === "list" ? (
          <Tree
            drives={drives}
            quick={quick}
            current={current ?? COMPUTER}
            children={children}
            expanded={expanded}
            onOpen={(path) => void openInTree(path)}
            onToggle={(path) => void toggleTree(path)}
          />
        ) : (
          <div className="folder-grid">
            {(current && current !== COMPUTER ? (children[current] ?? []).filter((entry) => entry.kind === "dir") : drives).length === 0 && (
              <p className="folder-empty">{t("No hay carpetas adentro.")}</p>
            )}
            {(current && current !== COMPUTER ? (children[current] ?? []).filter((entry) => entry.kind === "dir") : drives).map((dir) => (
              <button key={dir.path} className="folder-tile" title={dir.name} onClick={() => void openInTree(dir.path)}>
                <FolderGlyph />
                <span>{dir.name}</span>
              </button>
            ))}
          </div>
        )}
        {previewOpen && <div className="split-y" title={t("Arrastra para cambiar el alto")} onPointerDown={dragPreview} />}
        <div className={previewOpen ? "preview" : "preview closed"} style={previewOpen ? { height: previewH } : undefined}>
          <button type="button" className="tree-section tree-section-btn preview-head" aria-expanded={previewOpen} onClick={togglePreview}>
            <span>{previewOpen ? "▾" : "▸"}</span> {t("Vista previa")}
          </button>
          <div className="preview-tools" role="group" aria-label={t("Vista del preview")}>
            <button className={previewMode === "fit" ? "on" : ""} title={t("Ajustar")} aria-label={t("Ajustar")} onClick={() => setPreviewMode("fit")}>
              <FitGlyph />
            </button>
            <button className={previewMode === "ratio" ? "on" : ""} title={t("Mantener relación")} aria-label={t("Mantener relación")} onClick={() => setPreviewMode("ratio")}>
              <RatioGlyph />
            </button>
            <button className={previewMode === "native" ? "on" : ""} title={t("Tamaño normal")} aria-label={t("Tamaño normal")} onClick={() => setPreviewMode("native")}>
              <NativeGlyph />
            </button>
          </div>
          <div
            className={`preview-frame ${previewMode}`}
            title={focused ? t("Doble clic para ver") : undefined}
            onDoubleClick={() => {
              if (!focused) return;
              if (!isMedia(focused)) {
                openEntry(focused);
                return;
              }
              setZoom(1);
              setPan({ x: 0, y: 0 });
              setViewer(true);
            }}
          >
            {focused?.kind === "image" ? (
              previewMode === "native" ? (
                <img
                  src={mediaUrl(focused.path, focused.modifiedMs)}
                  alt=""
                  style={info?.width && info.height ? { width: info.width, height: info.height } : undefined}
                />
              ) : (
                srcFor(focused, previewBucket(previewH)) && (
                  <img src={srcFor(focused, previewBucket(previewH))} alt="" />
                )
              )
            ) : focused?.kind === "video" ? (
              <video src={mediaUrl(focused.path, focused.modifiedMs)} controls muted />
            ) : (
              focused?.kind === "file" ? (
              <span className="preview-file">
                <FileGlyph name={focused.name} size={56} />
              </span>
            ) : (
              <span>{focused?.kind === "dir" ? t("Carpeta") : t("Sin selección")}</span>
            )
            )}
          </div>
          {focused && <PreviewText entry={focused} info={info} exif={exif} onStripGps={() => void removeGps()} />}
          {focused && isMedia(focused) && (
            <RatingBar meta={meta[focused.path]} onRate={(rating) => void applyMeta({ rating })} onLabel={(label) => void applyMeta({ label })} />
          )}
        </div>
      </aside>
      ) : (
        <button className="rail" title={t("Mostrar carpetas")} aria-label={t("Mostrar carpetas")} onClick={() => setFoldersOpen(true)}>
          <span className="rail-ico">
            <PanelGlyph />
          </span>
        </button>
      )}
      {foldersOpen && <div className="split-x" title={t("Arrastra para cambiar el ancho")} onPointerDown={dragSide} />}
      <main className="main" ref={gridRef}>
        {!root && (
          <div className="empty">
            <div>
              <p>{t("Elige una carpeta. Las fotos se quedan en esta PC.")}</p>
              <button className="icon-btn gold" title={t("Abrir carpeta")} aria-label={t("Abrir carpeta")} onClick={() => void chooseFolder()}>
                <FolderGlyph />
              </button>
            </div>
          </div>
        )}
        {root && (
          <>
            <div className="main-head">
              <Breadcrumb path={current} onGo={(path) => void openInTree(path)} />
              <div className="head-tools">
                <div className="seg" role="group" aria-label={t("Carpeta")}>
                  <button title={t("Refrescar · F5")} aria-label={t("Refrescar")} disabled={!current || refreshing} onClick={() => void refreshList()}><RefreshGlyph spin={refreshing} /></button>
                  <button title={t("Nueva carpeta · Ctrl+Mayús+N")} aria-label={t("Nueva carpeta")} disabled={busy || !current || current === COMPUTER} onClick={() => void newFolder()}><NewFolderGlyph /></button>
                </div>
                {/* La key cambia al volver del visor, editor, comparador o Seleccionar: así la luz neón se repite al cambiar de interfaz. */}
                <div key={viewer || editing || compareFiles || cullItems ? "tapada" : "lista"} className="seg main-acts neon-frame" role="group" aria-label={t("Acciones")}>
                  <button className="accent" title={focused?.kind === "video" ? t("Ver el video · Enter") : t("Ver la foto · Enter")} disabled={focused?.kind !== "image" && focused?.kind !== "video"} onClick={() => focused && openEntry(focused)}><ViewGlyph /><span>{t("Ver")}</span></button>
                  <button className="primary" title={focused?.kind === "video" ? t("Editar el video: recortar, efectos y marca de agua · E") : t("Editar la foto: ajustes, recorte y marca de agua · E")} disabled={focused?.kind !== "image" && focused?.kind !== "video"} onClick={openEditor}><EditGlyph /><span>{t("Editar")}</span></button>
                  {studioHere && (
                    <button className="friend-btn" title={t("Abrir en el Studio (IA)")} aria-label={t("Abrir en el Studio")} onClick={() => void openInStudio()}>
                      <StudioGlyph />
                    </button>
                  )}
                </div>
                <div className="seg" role="group" aria-label={t("Vista y más")}>
                  <HeadMenu title={t("Vista y orden")} icon={iconSize === "list" ? <LinesGlyph /> : iconSize === "medium" ? <GridGlyph /> : <LargeGlyph />}>
                    {(close) => (
                      <>
                        <p className="menu-title">{t("Vista")}</p>
                        <MenuItem icon={<LinesGlyph />} label={t("Lista")} on={iconSize === "list"} onClick={() => { setIconSize("list"); close(); }} />
                        <MenuItem icon={<GridGlyph />} label={t("Iconos medianos")} on={iconSize === "medium"} onClick={() => { setIconSize("medium"); close(); }} />
                        <MenuItem icon={<LargeGlyph />} label={t("Iconos grandes")} on={iconSize === "large"} onClick={() => { setIconSize("large"); close(); }} />
                        <div className="menu-sep" />
                        <p className="menu-title">{t("Ordenar por")}</p>
                        <MenuItem icon={sortKey === "name" ? <CheckGlyph /> : <NameGlyph />} label={t("Nombre")} on={sortKey === "name"} onClick={() => toggleSort("name")} />
                        <MenuItem icon={sortKey === "type" ? <CheckGlyph /> : <TypeGlyph />} label={t("Tipo")} on={sortKey === "type"} onClick={() => toggleSort("type")} />
                        <MenuItem icon={sortKey === "size" ? <CheckGlyph /> : <SizeGlyph />} label={t("Peso")} on={sortKey === "size"} onClick={() => toggleSort("size")} />
                        <MenuItem icon={sortDir === "asc" ? <UpGlyph /> : <DownGlyph />} label={sortDir === "asc" ? t("Ascendente") : t("Descendente")} onClick={() => setSortDir((dir) => (dir === "asc" ? "desc" : "asc"))} />
                      </>
                    )}
                  </HeadMenu>
                  <HeadMenu title={t("Más acciones")} icon={<MoreGlyph />}>
                    {(close) => (
                      <>
                        <MenuItem icon={<CopyGlyph />} label={t("Copiar")} kbd="Ctrl+C" disabled={targets().length === 0} onClick={() => { copySelection(false); close(); }} />
                        <MenuItem icon={<CutGlyph />} label={t("Cortar")} kbd="Ctrl+X" disabled={targets().length === 0} onClick={() => { copySelection(true); close(); }} />
                        <MenuItem icon={<PasteGlyph />} label={t("Pegar")} kbd="Ctrl+V" disabled={!clip} onClick={() => { close(); void doPaste(); }} />
                        <MenuItem icon={<MoveGlyph />} label={t("Mover a…")} disabled={busy || !current || current === COMPUTER || targets().length === 0} onClick={() => { close(); void pickMoveDest(); }} />
                        <MenuItem icon={<TrashGlyph />} label={t("A la papelera")} kbd={t("Supr")} danger disabled={busy || !current || current === COMPUTER || targets().length === 0} onClick={() => { close(); void remove(false, targets()); }} />
                        <div className="menu-sep" />
                        <MenuItem icon={<CullGlyph />} label={t("Seleccionar las mejores")} kbd="S" disabled={photos.length === 0 || !current || current === COMPUTER} onClick={() => { close(); openCull(); }} />
                        <MenuItem icon={<CompareGlyph />} label={t("Comparar")} kbd="C" disabled={selectedImages < 2} onClick={() => { close(); openCompare(); }} />
                        <MenuItem icon={<SelectTypeGlyph />} label={t("Seleccionar todo")} kbd="Ctrl+A" onClick={() => { selectAll(); close(); }} />
                        {typeNames.length > 1 && (
                          <div className="menu-chips" aria-label={t("Seleccionar por tipo")}>
                            {typeNames.map((ext) => (
                              <button key={ext} title={t("Seleccionar los {ext}", { ext: ext.toUpperCase() })} onClick={() => { selectType(ext); close(); }}>{ext.toUpperCase()}</button>
                            ))}
                          </div>
                        )}
                        <div className="menu-sep" />
                        <MenuItem icon={<KeysGlyph />} label={t("Atajos de teclado")} kbd="?" onClick={() => { close(); setKeysOpen(true); }} />
                      </>
                    )}
                  </HeadMenu>
                  <button className={settingsOpen ? "on" : ""} title={t("Configuración")} aria-label={t("Configuración")} onClick={() => setSettingsOpen(true)}>
                    <SettingsGlyph />
                  </button>
                </div>
              </div>
            </div>
            {shown.length === 0 ? (
              <div className="grid-scroll">
                <div className="empty">
                  {filtering ? (
                    <div>
                      <p>{t("Ninguna foto coincide con el filtro.")}</p>
                      <button className="empty-act" onClick={() => { setFilterRating(0); setFilterLabel(""); }}>{t("Quitar el filtro")}</button>
                    </div>
                  ) : (
                    <div>
                      <p>{t("Esta carpeta está vacía.")}</p>
                      <div className="empty-acts">
                        <button className="empty-act ghost" onClick={() => void goUp()}><UpGlyph /> {t("Subir")}</button>
                        {current !== COMPUTER && <button className="empty-act ghost" onClick={() => void newFolder()}><NewFolderGlyph /> {t("Nueva carpeta")}</button>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <Grid
                  files={shown}
                  columns={columns}
                  rows={rows}
                  rowH={metrics.row}
                  gap={metrics.gap}
                  iconSize={iconSize}
                  edge={ICON_EDGE[iconSize]}
                  selected={selected}
                  meta={meta}
                  thumbSrc={(entry) => srcFor(entry, ICON_EDGE[iconSize])}
                  thumbRev={thumbRev}
                  requestThumb={requestThumb}
                  onSelect={(paths, additive) => {
                    setSelected((prev) => (additive ? [...new Set([...prev, ...paths])] : paths));
                    const last = paths[paths.length - 1];
                    if (last) {
                      setFocus(last);
                      anchor.current = shown.findIndex((entry) => entry.path === last);
                    } else if (!additive) {
                      setFocus(null);
                    }
                  }}
                  onClick={(event, index) => {
                    const path = shown[index].path;
                    if (event.shiftKey) {
                      const start = Math.min(anchor.current, index);
                      const end = Math.max(anchor.current, index);
                      setSelected(shown.slice(start, end + 1).map((entry) => entry.path));
                      setFocus(path);
                    } else if (event.ctrlKey || event.metaKey) {
                      setSelected((prev) =>
                        prev.includes(path) ? prev.filter((item) => item !== path) : [...prev, path],
                      );
                      setFocus(path);
                      anchor.current = index;
                    } else {
                      setSelected([path]);
                      setFocus(path);
                      anchor.current = index;
                    }
                  }}
                  renaming={renaming}
                  draft={draft}
                  onDraft={setDraft}
                  onStartRename={startRename}
                  onCommitRename={() => void commitRename()}
                  onCancelRename={cancelRename}
                  dirPath={current}
                  onMoveFiles={(paths, dest) => void moveInto(dest, paths)}
                  onContextMenu={openMenu}
                  onOpen={(index) => {
                    const entry = shown[index];
                    setSelected([entry.path]);
                    setFocus(entry.path);
                    anchor.current = index;
                    openEntry(entry);
                  }}
              />
            )}
            <div className="hint">
              <span>
                {busy
                  ? t("Trabajando…")
                  : selected.length > 1
                    ? t("{n} seleccionados", { n: selected.length })
                    : t("{dirs} carpetas · {files} archivos", { dirs: shown.filter((entry) => entry.kind === "dir").length, files: shown.filter((entry) => entry.kind !== "dir").length })}
              </span>
              <span>{t("Ctrl+A marca todo · Supr borra lo marcado · Ctrl+clic suma · Mayús+clic un rango")}</span>
            </div>
          </>
        )}
      </main>
      {root && (
        <aside className={`tools ${toolsOpen ? "open" : ""}`} aria-label={t("Herramientas")}>
          <button className="icon-btn tools-toggle" title={toolsOpen ? t("Ocultar herramientas") : t("Mostrar herramientas")} aria-label={toolsOpen ? t("Ocultar herramientas") : t("Mostrar herramientas")} onClick={toggleTools}>
            <ToolsGlyph open={toolsOpen} />
          </button>
          <section className="tool">
            <button className={`tool-head ${filtering ? "on" : ""}`} title={t("Filtrar por estrellas o etiqueta")} onClick={() => !toolsOpen && toggleTools()}>
              <FilterGlyph />
              {toolsOpen && <span>{t("Filtrar")}</span>}
            </button>
            {toolsOpen && (
              <div className="tool-body">
                <p className="menu-title">{t("Valoración mínima")}</p>
                <div className="tool-list">
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <button key={n} className={filterRating === n ? "on" : ""} onClick={() => setFilterRating(n)}>
                      {n === 0 ? t("Todas") : t("{stars} o más", { stars: "★".repeat(n) })}
                    </button>
                  ))}
                </div>
                <p className="menu-title">{t("Etiqueta")}</p>
                <div className="menu-labels">
                  <button className={filterLabel === "" ? "on" : ""} onClick={() => setFilterLabel("")}>{t("Todas")}</button>
                  {LABELS.map((item) => (
                    <button
                      key={item.id}
                      className={`dot ${filterLabel === item.id ? "on" : ""}`}
                      style={{ background: item.color }}
                      title={t(item.name)}
                      aria-label={t(item.name)}
                      onClick={() => setFilterLabel(filterLabel === item.id ? "" : item.id)}
                    />
                  ))}
                </div>
                {filtering && (
                  <button className="tool-action" onClick={() => { setFilterRating(0); setFilterLabel(""); }}>{t("Quitar filtros")}</button>
                )}
              </div>
            )}
          </section>
          <section className="tool">
            <button className="tool-head" title={t("Seleccionar las mejores · S")} disabled={photos.length === 0} onClick={() => (toolsOpen ? openCull() : toggleTools())}>
              <CullGlyph />
              {toolsOpen && <span>{t("Seleccionar")}</span>}
            </button>
            {toolsOpen && (
              <div className="tool-body">
                {(() => {
                  const c = tally(photos, Object.fromEntries(photos.map((e) => [e.path, meta[e.path]?.label ?? ""])));
                  const decided = photos.length - c.pending;
                  return (
                    <>
                      <p className="tool-hint">
                        {photos.length === 0
                          ? t("No hay fotos ni videos en esta carpeta.")
                          : decided === 0
                            ? t("Pasa por las {n}: → me quedo, ← descarto, ↑ dudosa.", { n: photos.length })
                            : t("{decided} de {n} decididas · {keep} me quedo · {drop} descarto", { decided, n: photos.length, keep: c.keep, drop: c.drop }) + (c.maybe ? t(" · {maybe} dudosas", { maybe: c.maybe }) : "") + "."}
                      </p>
                      <button className="tool-action" disabled={photos.length === 0} onClick={openCull}>
                        {decided === 0 ? t("Empezar") : c.pending > 0 ? t("Seguir seleccionando") : t("Ver resumen y repasar")}
                      </button>
                    </>
                  );
                })()}
              </div>
            )}
          </section>
          <section className="tool">
            <button className="tool-head" title={t("Comparar fotos · C")} onClick={() => (toolsOpen ? openCompare() : toggleTools())}>
              <CompareGlyph />
              {toolsOpen && <span>{t("Comparar")}</span>}
            </button>
            {toolsOpen && (
              <div className="tool-body">
                <p className="tool-hint">{t("Selecciona de 2 a 4 fotos y míralas lado a lado, con el zoom sincronizado.")}</p>
                <button className="tool-action" onClick={openCompare}>{t("Comparar la selección")}</button>
              </div>
            )}
          </section>
          <section className="tool">
            <button className="tool-head" title={dupBusy ? t("Buscando… clic para cancelar") : t("Buscar fotos duplicadas o parecidas en esta carpeta")} onClick={() => (dupBusy ? void cancelSimilar() : toolsOpen ? void scanDuplicates() : toggleTools())}>
              {dupBusy ? <SpinnerGlyph /> : <CopyGlyph />}
              {toolsOpen && <span>{t("Duplicados")}</span>}
            </button>
            {toolsOpen && (
              <div className="tool-body">
                <p className="tool-hint">
                  {dupBusy
                    ? t("Buscando fotos parecidas…")
                    : dupCount === null
                      ? t("Busca copias y fotos casi iguales en esta carpeta.")
                      : dupCount === 0
                        ? t("No encontré duplicados en esta carpeta.")
                        : tn(dupCount, "{n} grupo encontrado.", "{n} grupos encontrados.")}
                </p>
                <button className={`tool-action${dupBusy ? " cancel" : ""}`} disabled={!current} onClick={() => void (dupBusy ? cancelSimilar() : scanDuplicates())}>
                  {dupBusy ? t("Cancelar") : dupCount === null ? t("Buscar duplicados") : t("Buscar de nuevo")}
                </button>
              </div>
            )}
          </section>
          <section className="tool">
            <button className="tool-head" title={t("Poner una marca de agua a varias fotos o a toda la carpeta")} disabled={!current || current === COMPUTER} onClick={() => (toolsOpen ? setBatchOpen(true) : toggleTools())}>
              <StampGlyph />
              {toolsOpen && <span>{t("Marca en lote")}</span>}
            </button>
            {toolsOpen && (
              <div className="tool-body">
                <p className="tool-hint">{t("Aplica una marca de agua a las fotos seleccionadas o a toda la carpeta. Las copias salen en «con-marca».")}</p>
                <button className="tool-action" disabled={!current || current === COMPUTER} onClick={() => setBatchOpen(true)}>{t("Marcar en lote…")}</button>
              </div>
            )}
          </section>
        </aside>
      )}
      {viewer && focused && isMedia(focused) && (
        <Viewer
          file={focused}
          files={photos}
          filmstrip={config.filmstrip}
          meta={meta[focused.path]}
          info={info}
          onRotate={(op) => void runTransform(op, [focused.path])}
          onApplyLook={applyLookToFile}
          onRate={(rating) => void applyMeta({ rating })}
          onLabel={(label) => void applyMeta({ label })}
          zoom={zoom}
          pan={pan}
          edge={ICON_EDGE[iconSize]}
          thumbSrc={(entry) => srcFor(entry, ICON_EDGE[iconSize])}
          thumbRev={thumbRev}
          onClose={() => {
            setPlaying(false);
            setViewer(false);
          }}
          onToggleFilmstrip={() => void setFilmstrip(!config.filmstrip)}
          onCull={openCull}
          covered={editing}
          onEdit={openEditor}
          onDelete={() => void remove(false, [focused.path])}
          busy={busy}
          onStudio={studioHere ? () => void openInStudio() : undefined}
          canEdit={focused.kind === "image" || focused.kind === "video"}
          playing={playing}
          onTogglePlay={() => setPlaying((value) => !value)}
          onFocus={(path) => {
            setFocus(path);
            setSelected([path]);
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
          onZoom={changeZoom}
          onPan={setPan}
          requestThumb={requestThumb}
        />
      )}
      {cullItems && current && (
        <Cull
          items={cullItems}
          labels={Object.fromEntries(Object.entries(meta).map(([path, m]) => [path, m.label]))}
          folder={current}
          dupMaxDist={config.dupMaxDist}
          onLabel={setLabelOf}
          onTrash={trashCulled}
          onShowKept={() => {
            setFilterLabel("verde");
            setCullItems(null);
          }}
          onMoveKept={moveKept}
          onClose={() => setCullItems(null)}
        />
      )}
      {compareFiles && <Compare files={compareFiles} onClose={() => setCompareFiles(null)} onTrash={trashFromCompare} />}
      {keysOpen && <KeysPanel onClose={() => setKeysOpen(false)} />}
      {batchOpen && current && (
        <BatchMark
          current={current}
          files={files}
          selected={selected}
          onClose={() => setBatchOpen(false)}
          onDone={(summary) => {
            setToast(summary);
            void listDir(current).then((view) => {
              rememberDirs(view);
              setFiles(view.entries);
            });
          }}
        />
      )}
      {settingsOpen && (
        <div className="scrim" onPointerDown={(event) => event.target === event.currentTarget && setSettingsOpen(false)}>
          <div className="dialog settings" role="dialog" aria-modal="true" aria-label={t("Configuración")}>
            <nav className="set-tabs" role="tablist" aria-label={t("Secciones")}>
              {SETTINGS_TABS.map(([id, label, Icon]) => (
                <button key={id} role="tab" aria-selected={settingsTab === id} className={settingsTab === id ? "on" : ""} onClick={() => setSettingsTab(id)}>
                  <Icon size={16} strokeWidth={1.8} /> {t(label)}
                </button>
              ))}
            </nav>
            <div className="set-main">
              <div className="set-body" role="tabpanel">
                {settingsTab === "about" && (
                  <div className="about">
                    <AppIcon size={96} />
                    <h2>PhotoVisor</h2>
                    {appVersion && <span className="about-ver">{t("Versión {v}", { v: appVersion })}</span>}
                    <p className="about-tag">{t("Visor y editor de fotos y videos para Windows.")}</p>
                    <p className="about-by">
                      {t("Hecho por")}{" "}
                      <button type="button" className="link-btn" title="brunojimenez.cl" onClick={() => void openAuthor().catch((error) => setToast(String(error)))}>
                        Bruno Jiménez Chávez
                      </button>
                    </p>
                    <div className="about-cards">
                      <div>
                        <strong>{t("Privado")}</strong>
                        <span>{t("PhotoVisor no envía datos: tus fotos, los ajustes y el catálogo se quedan en este equipo.")}</span>
                      </div>
                      <div>
                        <strong>{t("Créditos")}</strong>
                        <span>{t("Hecho con Tauri y React. Íconos: Lucide (ISC). Emojis: Fluent Emoji Flat de Microsoft (MIT). Video con FFmpeg, incluido.")}</span>
                      </div>
                    </div>
                    <FfmpegCard onError={setToast} />
                    <div className="about-acts">
                      <button type="button" className="text-btn" title={t("Abrir github.com/brunojimenez/photovisor en el navegador")} onClick={() => void openRepo().catch((error) => setToast(String(error)))}>
                        {t("Ver en GitHub")}
                      </button>
                      <UpdateButton onMessage={setToast} />
                      <button type="button" className="text-btn" onClick={() => { setSettingsOpen(false); setKeysOpen(true); }}>
                        {t("Atajos de teclado")}
                      </button>
                      <button type="button" className="text-btn" title={t("Abre la carpeta con el registro de errores")} onClick={() => void openLogDir().catch((error) => setToast(String(error)))}>
                        {t("Abrir registro")}
                      </button>
                      <button
                        type="button"
                        className="text-btn"
                        title={t("Copia versión, Windows, FFmpeg y los últimos errores para pegarlos en un reporte")}
                        onClick={() =>
                          void diagnostics()
                            .then((text) => navigator.clipboard.writeText(text))
                            .then(() => setToast(t("Diagnóstico copiado")))
                            .catch((error) => setToast(String(error)))
                        }
                      >
                        {t("Copiar diagnóstico")}
                      </button>
                    </div>
                  </div>
                )}
                {settingsTab === "look" && (
                  <section className="set-sec">
                    <label className="set-row">
                      <span>{t("Idioma")}</span>
                      <select value={config.language ?? "auto"} onChange={(event) => { const language = event.target.value as Config["language"]; setLang(language); updateConfig({ language }); }}>
                        <option value="auto">{t("El de Windows")}</option>
                        <option value="es">Español</option>
                        <option value="en">English</option>
                        <option value="pt">Português</option>
                      </select>
                    </label>
                    <label className="set-row">
                      <span>{t("Tamaño de los íconos")}</span>
                      <select value={iconSize} onChange={(event) => setIconSize(event.target.value as IconSize)}>
                        <option value="list">{t("Lista")}</option>
                        <option value="medium">{t("Medianos")}</option>
                        <option value="large">{t("Grandes")}</option>
                      </select>
                    </label>
                    <label className="set-row">
                      <span>{t("Miniaturas dentro de las carpetas")}</span>
                      <input type="checkbox" checked={config.folderPreviews} onChange={(event) => void setFolderPreviews(event.target.checked)} />
                    </label>
                    <p className="set-hint">{t("Muestra hasta 4 fotos o videos en el ícono de cada carpeta. Apagado, la lista carga más liviana.")}</p>
                    <label className="set-row">
                      <span>{t("Panel de carpetas")}</span>
                      <input type="checkbox" checked={foldersOpen} onChange={(event) => setFoldersOpen(event.target.checked)} />
                    </label>
                    <label className="set-row">
                      <span>{t("Panel de herramientas")}</span>
                      <input type="checkbox" checked={toolsOpen} onChange={(event) => event.target.checked !== toolsOpen && toggleTools()} />
                    </label>
                  </section>
                )}
                {settingsTab === "photos" && (
                  <>
                  <section className="set-sec">
                    <h3>{t("Calidad al guardar ediciones")}</h3>
                    {(
                      [
                        ["JPG", "jpegQuality", 50, 100],
                        ["WebP", "webpQuality", 30, 100],
                        ["AVIF", "avifQuality", 30, 100],
                      ] as const
                    ).map(([label, key, min, max]) => (
                      <label className="set-row" key={key}>
                        <span>{label}</span>
                        <span className="set-range">
                          <input type="range" min={min} max={max} value={config[key]} onChange={(event) => updateConfig({ [key]: Number(event.target.value) })} />
                          <output>{config[key]}</output>
                        </span>
                      </label>
                    ))}
                    <p className="set-hint">{t("Más alto = más fiel y más pesado. Cada formato se usa cuando la foto original es de ese mismo formato.")}</p>
                  </section>
                  <section className="set-sec">
                    <h3>{t("Duplicados")}</h3>
                    <label className="set-row">
                      <span>{t("Qué tan parecidas deben ser")}</span>
                      <select value={config.dupMaxDist} onChange={(event) => updateConfig({ dupMaxDist: Number(event.target.value) })}>
                        <option value={2}>{t("Casi idénticas")}</option>
                        <option value={4}>{t("Normal")}</option>
                        <option value={8}>{t("Amplio")}</option>
                        <option value={12}>{t("Muy amplio")}</option>
                      </select>
                    </label>
                    <p className="set-hint">{t("Con «Amplio» aparecen más grupos, pero también fotos solo parecidas. Los nombres con (N) o «copia» se agrupan con un margen extra.")}</p>
                  </section>
                  </>
                )}
                {settingsTab === "storage" && (
                  <section className="set-sec">
                    <h3>{t("Caché de miniaturas")}</h3>
                    <div className="set-row">
                      <span>{t("Caché: {size}", { size: cacheBytes == null ? t("midiendo…") : formatBig(cacheBytes) })}</span>
                      <button className="text-btn" disabled={cacheBusy || !cacheBytes} onClick={() => void emptyCache()}>
                        {cacheBusy ? t("Vaciando…") : t("Vaciar caché")}
                      </button>
                    </div>
                    <label className="set-row">
                      <span>{t("Tamaño máximo")}</span>
                      <select value={config.cacheMaxMb} onChange={(event) => updateConfig({ cacheMaxMb: Number(event.target.value) })}>
                        {[256, 512, 1024, 2048, 5120, 10240].map((mb) => (
                          <option key={mb} value={mb}>{mb < 1024 ? `${mb} MB` : `${mb / 1024} GB`}</option>
                        ))}
                      </select>
                    </label>
                    <p className="set-hint">{t("Al abrir PhotoVisor se borra lo usado hace más tiempo hasta quedar bajo el tope. Las copias de vista previa de video se borran tras 14 días sin uso. No toca la caché de Windows ni tus estrellas y etiquetas.")}</p>
                  </section>
                )}
                {settingsTab === "confirm" && (
                  <section className="set-sec">
                    <label className="set-row">
                      <span>{t("Preguntar antes de borrar sin papelera")}</span>
                      <input type="checkbox" checked={!config.shiftDeleteWithoutAsking} onChange={(event) => updateConfig({ shiftDeleteWithoutAsking: !event.target.checked })} />
                    </label>
                    <label className="set-row">
                      <span>{t("Preguntar al cerrar el editor con cambios")}</span>
                      <input type="checkbox" checked={!config.discardEditWithoutAsking} onChange={(event) => updateConfig({ discardEditWithoutAsking: !event.target.checked })} />
                    </label>
                  </section>
                )}
              </div>
              <div className="dialog-actions">
                <button className="text-btn" onClick={() => setSettingsOpen(false)}>{t("Listo")}</button>
              </div>
            </div>
          </div>
        </div>
      )}
      <FfmpegMissingDialog />
      {dupes && dupes[dupIdx] && (
        <div className="scrim">
          <div className="dialog dupes" role="dialog" aria-modal="true">
            <h2>{t("Fotos duplicadas o parecidas")}</h2>
            <p>{t("Grupo {i} de {n}. Las marcadas van a la papelera; puedes cambiar las marcas.", { i: dupIdx + 1, n: dupes.length })}</p>
            <div className="dupes-list">
              <div className="dupes-group">
                {dupes[dupIdx].map((path) => (
                  <label className="dupes-item" key={path} title={path}>
                    <DupThumb path={path} />
                    <span className="dupes-name">{path.split(/[\\/]/).pop()}</span>
                    {isCopyName(path) && <span className="dupes-tag" title={t("El nombre termina en (N) o «copia»: chocó con otro archivo")}>{t("posible copia")}</span>}
                    <input
                      type="checkbox"
                      checked={!!dupPick[path]}
                      onChange={(event) => setDupPick((prev) => ({ ...prev, [path]: event.target.checked }))}
                    />
                  </label>
                ))}
              </div>
            </div>
            <div className="dialog-actions">
              <button className="text-btn" onClick={() => setDupes(null)}>{t("Descartar todos")}</button>
              <button className="text-btn" onClick={() => nextDupGroup()}>
                {dupIdx + 1 < dupes.length ? t("Saltar") : t("Terminar")}
              </button>
              <button
                className="danger"
                disabled={busy || !dupes[dupIdx].some((path) => dupPick[path])}
                onClick={() => void trashDupGroup()}
              >
                {t("A la papelera ({n}) y siguiente", { n: dupes[dupIdx].filter((path) => dupPick[path]).length })}
              </button>
            </div>
          </div>
        </div>
      )}
      {menu && (
        <div
          className="ctx-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.min(menu.y, window.innerHeight - 340) }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {menu.entry && (
            <button onClick={() => { const entry = menu.entry!; setMenu(null); openEntry(entry); }}><OpenGlyph /> {t("Abrir")}</button>
          )}
          {menu.entry && <button onClick={() => { setMenu(null); void revealSelected(); }}><RevealGlyph /> {t("Mostrar en el Explorador")}</button>}
          {!menu.entry && <button onClick={() => { setMenu(null); void revealSelected(); }}><RevealGlyph /> {t("Abrir esta carpeta en el Explorador")}</button>}
          {menu.entry && selectedImages >= 2 && <button onClick={() => { setMenu(null); openCompare(); }}><CompareGlyph /> {t("Comparar {n} fotos", { n: Math.min(selectedImages, COMPARE_MAX) })} <kbd>C</kbd></button>}
          <hr />
          {menu.entry && <button onClick={() => { setMenu(null); copySelection(false); }}><CopyGlyph /> {t("Copiar")} <kbd>Ctrl+C</kbd></button>}
          {menu.entry && <button onClick={() => { setMenu(null); copySelection(true); }}><CutGlyph /> {t("Cortar")} <kbd>Ctrl+X</kbd></button>}
          <button disabled={!clip} onClick={() => { setMenu(null); void doPaste(); }}><PasteGlyph /> {t("Pegar aquí")} <kbd>Ctrl+V</kbd></button>
          {menu.entry && <button onClick={() => { setMenu(null); void pickMoveDest(); }}><MoveGlyph /> {t("Mover a…")}</button>}
          <hr />
          <button onClick={() => { setMenu(null); void newFolder(); }}><NewFolderGlyph /> {t("Nueva carpeta")} <kbd>{t("Ctrl+Mayús+N")}</kbd></button>
          {menu.entry && targets().length === 1 && (
            <button onClick={() => { const entry = menu.entry!; setMenu(null); startRename(entry); }}><RenameGlyph /> {t("Cambiar nombre")} <kbd>F2</kbd></button>
          )}
          <button onClick={() => { setMenu(null); void copyPathText(); }}><PathGlyph /> {t("Copiar ruta")}</button>
          {menu.entry && (
            <>
              <hr />
              <button className="danger-item" onClick={() => { setMenu(null); void remove(false, targets()); }}><TrashGlyph /> {t("Eliminar")} <kbd>{t("Supr")}</kbd></button>
            </>
          )}
        </div>
      )}
      {confirmPaths && (
        <div className="scrim">
          <div className="dialog" role="dialog" aria-modal="true">
            <h2>{t("Borrar sin papelera")}</h2>
            <p>
              {tn(confirmPaths.length, "Este archivo se borra de forma permanente.", "Se borran {n} archivos de forma permanente.")}
            </p>
            <label>
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
              />
              {t("No volver a preguntar")}
            </label>
            <div className="dialog-actions">
              <button className="text-btn" onClick={() => setConfirmPaths(null)}>{t("Cancelar")}</button>
              <button
                className="danger"
                onClick={() => {
                  const paths = confirmPaths;
                  setConfirmPaths(null);
                  if (remember) {
                    const next = { ...config, shiftDeleteWithoutAsking: true };
                    setConfig(next);
                    void saveConfig(next);
                  }
                  void remove(true, paths);
                }}
              >
                {t("Borrar")}
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmDiscard && (
        <div className="scrim">
          <div className="dialog" role="dialog" aria-modal="true">
            <h2>{t("Cerrar la edición")}</h2>
            <p>{t("Si cierras ahora, se pierden los cambios de esta foto.")}</p>
            <label>
              <input type="checkbox" checked={forgetDiscard} onChange={(event) => setForgetDiscard(event.target.checked)} />
              {t("No volver a preguntar")}
            </label>
            <div className="dialog-actions">
              <button className="text-btn" onClick={() => setConfirmDiscard(false)}>{t("Seguir")}</button>
              <button
                className="danger"
                onClick={() => {
                  setConfirmDiscard(false);
                  if (forgetDiscard) {
                    const next = { ...config, discardEditWithoutAsking: true };
                    setConfig(next);
                    void saveConfig(next);
                  }
                  setEditing(false);
                  setEditorDirty(false);
                }}
              >
                {t("Cerrar")}
              </button>
            </div>
          </div>
        </div>
      )}
      {editing && focused?.kind === "video" && (
        <VideoEditor
          key={focused.path}
          entry={focused}
          onClose={() => setEditing(false)}
          onOpenPhoto={(path) => {
            setEditing(false);
            void (async () => {
              if (current) await refresh(current, [path], 0);
              setFocus(path);
              setEditorDirty(false);
              setEditorStart({});
              setEditing(true);
            })().catch((error: unknown) => setToast(String(error)));
          }}
        />
      )}
      {editing && focused?.kind === "image" && (
        <Editor
          key={editorKey}
          src={editBase || mediaUrl(focused.path, focused.modifiedMs)}
          local
          folderSave
          styleThumbs={STYLE_THUMBS}
          caption={[focused.name, info?.width && info.height ? `${info.width} × ${info.height}` : "", formatSize(info?.size ?? focused.size)].filter(Boolean).join(" · ")}
          onCancel={requestCloseEditor}
          onDirtyChange={setEditorDirty}
          outputType={
            /\.jpe?g$/i.test(focused.path)
              ? "image/jpeg"
              : /\.webp$/i.test(focused.path)
                ? "image/webp"
                : /\.avif$/i.test(focused.path)
                  ? "image/avif"
                  : "image/png"
          }
          onSave={onEditorSave}
          onSuggestTilt={() => suggestTilt(focused.path)}
          startTool={editorStart.tool}
          startAiMode={editorStart.mode}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function PreviewText(props: { entry: Entry; info: FileInfo | null; exif: ExifSummary | null; onStripGps: () => void }) {
  const dims =
    props.info?.width && props.info.height ? `${props.info.width} × ${props.info.height}` : props.entry.kind === "video" ? t("Video") : "";
  const e = props.exif;
  const shot = e ? [e.focal, e.aperture, e.exposure, e.iso ? `ISO ${e.iso}` : null].filter(Boolean).join(" · ") : "";
  const hasGps = e?.lat != null && e.lon != null;
  return (
    <>
      <p className="name">{props.entry.name}</p>
      <p className="meta">
        {[dims, formatSize(props.info?.size ?? props.entry.size), formatWhen(props.info?.modifiedMs ?? props.entry.modifiedMs)]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {e && (e.camera || e.lens || e.taken || shot || hasGps) && (
        <div className="exif">
          {e.camera && <p className="meta">{e.camera}</p>}
          {e.lens && <p className="meta">{e.lens}</p>}
          {shot && <p className="meta">{shot}</p>}
          {e.taken && <p className="meta">{e.taken}</p>}
          {hasGps && (
            <p className="meta">
              {t("Ubicación:")} {e.lat!.toFixed(5)}, {e.lon!.toFixed(5)}{" "}
              <button className="text-btn" title={t("Borra las coordenadas GPS del archivo; la foto no cambia")} onClick={props.onStripGps}>
                {t("Quitar")}
              </button>
            </p>
          )}
        </div>
      )}
    </>
  );
}

function summary(report: BatchReport) {
  const parts: string[] = [];
  if (report.done.length > 0) parts.push(tn(report.done.length, "{n} listo", "{n} listos"));
  if (report.skipped.length > 0) parts.push(tn(report.skipped.length, "{n} omitido", "{n} omitidos"));
  if (report.errors.length > 0) parts.push(report.errors[0]);
  return parts.join(" · ") || t("Sin cambios");
}

function Grid(props: {
  files: Entry[];
  columns: number;
  rows: number;
  rowH: number;
  gap: number;
  iconSize: IconSize;
  edge: number;
  selected: string[];
  meta: Record<string, Meta>;
  thumbSrc: (entry: Entry) => string | undefined;
  thumbRev: number;
  requestThumb: (entry: Entry, edge: number) => void;
  onClick: (event: MouseEvent, index: number) => void;
  onOpen: (index: number) => void;
  onSelect: (paths: string[], additive: boolean) => void;
  renaming: string | null;
  draft: string;
  onDraft: (value: string) => void;
  onStartRename: (entry: Entry) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  /** Carpeta que se está viendo (no es un destino válido al arrastrar). */
  dirPath: string | null;
  onMoveFiles: (paths: string[], dest: string) => void;
  onContextMenu: (event: MouseEvent, entry: Entry | null) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const [range, setRange] = useState({ start: 0, end: 8, height: 600 });
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const start = Math.max(0, Math.floor(el.scrollTop / props.rowH) - 2);
      const end = Math.min(props.rows, Math.ceil((el.scrollTop + el.clientHeight) / props.rowH) + 2);
      setRange({ start, end, height: el.clientHeight });
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [props.rows, props.columns, props.rowH]);

  const indexes: number[] = [];
  for (let row = range.start; row < range.end; row += 1) indexes.push(row);

  /** Arrastrar archivos o carpetas hasta una carpeta del panel, del árbol o de la ruta para moverlos. */
  function beginDrag(event: ReactPointerEvent, entry: Entry) {
    if (event.button !== 0 || props.renaming || isDrive(entry)) return;
    if ((event.target as HTMLElement).closest("input")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let ghost: HTMLDivElement | null = null;
    let over: HTMLElement | null = null;
    let paths: string[] = [];
    let cancelled = false;
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key);
      over?.classList.remove("drop-over");
      ghost?.remove();
      document.body.classList.remove("dragging-files");
    };
    const move = (e: PointerEvent) => {
      if (!started) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
        started = true;
        paths = props.selected.includes(entry.path) ? props.selected : [entry.path];
        if (!props.selected.includes(entry.path)) props.onSelect([entry.path], false);
        ghost = document.createElement("div");
        ghost.className = "drag-ghost";
        ghost.textContent = paths.length === 1 ? entry.name : `${paths.length} elementos`;
        document.body.appendChild(ghost);
        document.body.classList.add("dragging-files");
      }
      if (ghost) ghost.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 14}px)`;
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-drop]") ?? null;
      const dest = el?.dataset.drop;
      const next = el && dest && dest !== props.dirPath && !paths.includes(dest) ? el : null;
      if (next !== over) {
        over?.classList.remove("drop-over");
        next?.classList.add("drop-over");
        over = next;
      }
    };
    const end = () => {
      const dest = over?.dataset.drop;
      const moved = started && !cancelled;
      finish();
      if (!started) return;
      suppressClick.current = true;
      setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (moved && dest) props.onMoveFiles(paths, dest);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        cancelled = true;
        over?.classList.remove("drop-over");
        over = null;
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key);
  }

  function onBackgroundDown(event: ReactPointerEvent) {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest(".cell") || target.closest("input")) return;
    const host = scrollRef.current;
    if (!host) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    const move = (e: PointerEvent) => {
      setBand({
        x: Math.min(startX, e.clientX),
        y: Math.min(startY, e.clientY),
        w: Math.abs(e.clientX - startX),
        h: Math.abs(e.clientY - startY),
      });
    };
    const up = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const rect = new DOMRect(
        Math.min(startX, e.clientX),
        Math.min(startY, e.clientY),
        Math.abs(e.clientX - startX),
        Math.abs(e.clientY - startY),
      );
      setBand(null);
      if (rect.width < 4 && rect.height < 4) {
        if (!additive) props.onSelect([], false);
        return;
      }
      const paths: string[] = [];
      host.querySelectorAll<HTMLElement>("[data-path]").forEach((node) => {
        const box = node.getBoundingClientRect();
        const hit = box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top;
        if (hit && node.dataset.path) paths.push(node.dataset.path);
      });
      props.onSelect(paths, additive);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  return (
    <div className="grid-scroll" ref={scrollRef} onPointerDown={onBackgroundDown} onContextMenu={(event) => props.onContextMenu(event, null)}>
      {band && <div className="band" style={{ left: band.x, top: band.y, width: band.w, height: band.h }} />}
      <div className="grid-space" style={{ height: props.rows * props.rowH }}>
        {indexes.map((row) => (
          <div
            key={row}
            className="grid-row"
            style={{
              top: row * props.rowH,
              height: props.rowH - props.gap,
              gridTemplateColumns: `repeat(${props.columns}, minmax(0, 1fr))`,
            }}
          >
            {Array.from({ length: props.columns }, (_, col) => {
              const index = row * props.columns + col;
              const entry = props.files[index];
              if (!entry) return <div key={col} />;
              const src = props.thumbSrc(entry);
              const editingName = props.renaming === entry.path;
              return (
                <div
                  key={entry.path}
                  data-path={entry.path}
                  data-drop={entry.kind === "dir" ? entry.path : undefined}
                  className={`cell ${props.iconSize}${props.selected.includes(entry.path) ? " selected" : ""}`}
                  onPointerDown={(event) => beginDrag(event, entry)}
                  onDragStart={(event) => event.preventDefault()}
                  onClick={(event) => {
                    if (suppressClick.current) return;
                    props.onClick(event, index);
                  }}
                  onDoubleClick={() => props.onOpen(index)}
                  onContextMenu={(event) => {
                    event.stopPropagation();
                    props.onContextMenu(event, entry);
                  }}
                >
                  {entry.kind === "dir" ? (
                    props.iconSize !== "list" && entry.preview?.length ? (
                      <FolderMosaic entry={entry} thumbSrc={props.thumbSrc} requestThumb={props.requestThumb} tick={props.thumbRev} />
                    ) : (
                      <div className={`thumb folder${folderCount(entry) === 0 ? " no-items" : ""}`} title={folderSummary(entry)}>
                        <FolderGlyph />
                      </div>
                    )
                  ) : entry.kind === "file" ? (
                    <div className="thumb file" title={entry.name}>
                      <FileGlyph name={entry.name} size={props.iconSize === "list" ? 22 : 48} />
                    </div>
                  ) : (
                    <Thumb entry={entry} edge={props.edge} src={src} requestThumb={props.requestThumb} tick={props.thumbRev} />
                  )}
                  {editingName ? (
                    <input
                      className="name-edit"
                      value={props.draft}
                      autoFocus
                      aria-label={t("Nuevo nombre")}
                      onClick={(event) => event.stopPropagation()}
                      onDoubleClick={(event) => event.stopPropagation()}
                      onChange={(event) => props.onDraft(event.target.value)}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") props.onCommitRename();
                        if (event.key === "Escape") props.onCancelRename();
                      }}
                      onBlur={props.onCommitRename}
                    />
                  ) : (
                    <b
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        props.onStartRename(entry);
                      }}
                    >
                      {entry.name}
                    </b>
                  )}
                  {entry.kind === "dir" && props.iconSize !== "list" && !editingName && <small className="folder-info">{folderSummary(entry)}</small>}
                  <Badge meta={props.meta[entry.path]} />
                  {props.iconSize === "list" && !editingName && (
                    <>
                      <em title={entry.kind === "dir" ? folderSummary(entry) : undefined}>
                        {entry.kind === "dir" ? folderSummary(entry) : fileExt(entry.name) || entry.kind}
                      </em>
                      <em>{formatSize(entry.size)}</em>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

const isMedia = (entry: Entry) => entry.kind === "image" || entry.kind === "video";

/** Los discos de «Este equipo» no traen conteo: se muestran normales, no como carpetas vacías. */
const isDrive = (entry: Entry) => /^[A-Za-z]:.?$/.test(entry.path);

function folderCount(entry: Entry) {
  if (isDrive(entry)) return 1;
  return (entry.dirs ?? 0) + (entry.media ?? 0) + (entry.others ?? 0) + (entry.hidden ?? 0);
}

/** «3 carpetas · 12 fotos · 2 otros» (lo que no es foto ni video no se ve en la vista, pero cuenta). */
function folderSummary(entry: Entry) {
  if (isDrive(entry)) return t("Disco");
  const parts: string[] = [];
  if (entry.dirs) parts.push(tn(entry.dirs, "{n} carpeta", "{n} carpetas"));
  if (entry.media) parts.push(tn(entry.media, "{n} foto o video", "{n} fotos y videos"));
  if (entry.hidden) parts.push(tn(entry.hidden, "{n} oculto", "{n} ocultos"));
  if (entry.others) parts.push(tn(entry.others, "{n} otro archivo", "{n} otros archivos"));
  return parts.length > 0 ? parts.join(" · ") : t("Vacía");
}

/** Windows agrega "(2)" o "- copia" al nombre cuando choca con otro archivo. */
function isCopyName(path: string) {
  const name = path.split(/[\\/]/).pop() ?? path;
  return /\s*\(\d+\)\.[^.]+$/.test(name) || /\s-\s(copia|copy)(\s*\(\d+\))?\.[^.]+$/i.test(name);
}

/** El ícono de la app (dos lentes sobre dos cachetes), el mismo de `src-tauri/icon-source.svg`. */
function AppIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden="true" className="app-icon">
      <defs>
        <radialGradient id="appIconVol" cx="0.3" cy="0.25" r="0.95">
          <stop offset="0" stopColor="#ff9cf6" />
          <stop offset="0.55" stopColor="#d946ef" />
          <stop offset="1" stopColor="#7c3aed" />
        </radialGradient>
      </defs>
      <rect width="128" height="128" rx="28" fill="#14121c" />
      <path d="M62 22 C42 16 8 34 8 72 C8 104 40 116 62 103 Z" fill="url(#appIconVol)" />
      <path d="M66 22 C86 16 120 34 120 72 C120 104 88 116 66 103 Z" fill="url(#appIconVol)" />
      <circle cx="39" cy="74" r="19" fill="#1b1633" stroke="#fff" strokeWidth="6" />
      <circle cx="89" cy="74" r="19" fill="#1b1633" stroke="#fff" strokeWidth="6" />
      <circle cx="32" cy="66" r="5" fill="#fff" />
      <circle cx="82" cy="66" r="5" fill="#fff" />
    </svg>
  );
}

function DupThumb(props: { path: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let live = true;
    thumbnail(props.path, 128, "sharp")
      .then((b64) => live && setSrc(`data:image/jpeg;base64,${b64}`))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [props.path]);
  return src ? <img className="dupes-thumb" src={src} alt="" /> : <span className="dupes-thumb" />;
}

function NativeGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <text x="8" y="11" textAnchor="middle" fontSize="7.5" fill="currentColor" fontFamily="Segoe UI, sans-serif">1:1</text>
    </svg>
  );
}

/** Ícono de carpeta con hasta 4 fotos o videos de adentro. Pide solo la miniatura rápida (edge 0). */
/** Nítida de respaldo para el mosaico cuando Windows no tiene la miniatura en caché. */
const MOSAIC_FALLBACK_EDGE = 160;

function FolderMosaic(props: {
  entry: Entry;
  thumbSrc: (entry: Entry) => string | undefined;
  requestThumb: (entry: Entry, edge: number) => void;
  tick: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const items: Entry[] = (props.entry.preview ?? []).map((item) => ({ name: "", size: 0, ...item }));
  const key = items.map((item) => `${item.path}|${item.modifiedMs}`).join("\n");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver((seen) => {
      if (seen.some((item) => item.isIntersecting)) items.forEach((item) => props.requestThumb(item, 0));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [key]);
  return (
    <div className={`thumb folder mosaic n${items.length}`} ref={ref} title={folderSummary(props.entry)}>
      {items.map((item) => {
        const src = props.thumbSrc(item);
        return <span key={item.path}>{src && <img src={src} alt="" draggable={false} />}</span>;
      })}
      <span className="mosaic-badge"><FolderGlyph /></span>
    </div>
  );
}

function Thumb(props: {
  entry: Entry;
  edge: number;
  src: string | undefined;
  requestThumb: (entry: Entry, edge: number) => void;
  tick: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !isMedia(props.entry)) return;
    const observer = new IntersectionObserver((items) => {
      if (items.some((item) => item.isIntersecting)) props.requestThumb(props.entry, props.edge);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [props.entry.path, props.entry.modifiedMs, props.edge]);
  return (
    <div className={`thumb media ${props.entry.kind}${props.src ? " loaded" : ""}`} ref={ref}>
      {props.src ? <img src={props.src} alt="" draggable={false} /> : <span>{props.entry.kind === "video" ? t("Video") : ""}</span>}
      <KindBadge kind={props.entry.kind} />
    </div>
  );
}
