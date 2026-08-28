import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { useNavigate } from "react-router-dom";
import { novelRepository } from "../data/repository";
import { progressStorage } from "../services/storage";
import type { Book, Chapter } from "../types/models";

type SpeechStatus = "idle" | "playing" | "paused" | "loading" | "error";

interface SpeechSession {
  status: SpeechStatus;
  book?: Book;
  chapter?: Chapter;
  paragraphIndex: number;
  rate: number;
  autoNext: boolean;
  voiceURI?: string;
  message?: string;
}

interface StartOptions {
  book: Book;
  chapter: Chapter;
  paragraphIndex?: number;
}

interface SpeechReaderValue extends SpeechSession {
  supported: boolean;
  voices: SpeechSynthesisVoice[];
  start: (options: StartOptions) => void;
  toggle: () => void;
  stop: () => void;
  moveParagraph: (delta: number) => void;
  moveChapter: (delta: number) => Promise<void>;
  setRate: (rate: number) => void;
  setVoice: (voiceURI: string) => void;
  setAutoNext: (value: boolean) => void;
  sleepTimerEndsAt?: number;
  sleepTimerRemaining: number;
  setSleepTimer: (minutes: number | null) => void;
}

const initialSession: SpeechSession = {
  status: "idle",
  paragraphIndex: 0,
  rate: 1,
  autoNext: true
};

const SpeechReaderContext = createContext<SpeechReaderValue | null>(null);

export function SpeechReaderProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const supported = typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  const [session, setSession] = useState<SpeechSession>(initialSession);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [sleepTimerEndsAt, setSleepTimerEndsAt] = useState<number>();
  const [sleepTimerRemaining, setSleepTimerRemaining] = useState(0);
  const sessionRef = useRef(session);
  const generationRef = useRef(0);
  const speakAtRef = useRef<(value: SpeechSession, paragraphIndex: number) => void>(() => undefined);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    if (!supported) return;
    const refreshVoices = () => {
      const available = window.speechSynthesis.getVoices();
      setVoices(available.filter(voice => voice.lang.toLowerCase().startsWith("vi")));
    };
    refreshVoices();
    window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", refreshVoices);
  }, [supported]);

  const saveProgress = useCallback((value: SpeechSession) => {
    if (!value.book || !value.chapter || value.chapter.content.length === 0) return;
    progressStorage.saveSpeech({
      bookId: value.book.id,
      chapterNumber: value.chapter.number,
      paragraphIndex: Math.min(value.paragraphIndex, value.chapter.content.length - 1),
      paragraphCount: value.chapter.content.length,
      playbackRate: value.rate,
      autoNext: value.autoNext,
      voiceURI: value.voiceURI,
      voiceLocale: voices.find(voice => voice.voiceURI === value.voiceURI)?.lang ?? "vi-VN",
      updatedAt: new Date().toISOString()
    });
  }, [voices]);

  const scrollToParagraph = useCallback((chapterNumber: number, paragraphIndex: number) => {
    window.requestAnimationFrame(() => {
      const readerChapter = document.querySelector<HTMLElement>("[data-reader-chapter]");
      if (readerChapter?.dataset.readerChapter !== String(chapterNumber)) return;
      document.querySelector<HTMLElement>(`[data-paragraph-index="${paragraphIndex}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, []);

  const speakAt = useCallback((nextSession: SpeechSession, paragraphIndex: number) => {
    if (!supported || !nextSession.book || !nextSession.chapter) return;
    const text = nextSession.chapter.content[paragraphIndex]?.trim();
    if (!text) return;

    const generation = ++generationRef.current;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "vi-VN";
    utterance.rate = nextSession.rate;
    const chosenVoice = window.speechSynthesis.getVoices().find(voice => voice.voiceURI === nextSession.voiceURI)
      ?? window.speechSynthesis.getVoices().find(voice => voice.lang.toLowerCase().startsWith("vi"));
    if (chosenVoice) utterance.voice = chosenVoice;

    const playingSession = { ...nextSession, status: "playing" as const, paragraphIndex, message: undefined };
    sessionRef.current = playingSession;
    setSession(playingSession);
    saveProgress(playingSession);
    scrollToParagraph(nextSession.chapter.number, paragraphIndex);

    utterance.onend = async () => {
      if (generation !== generationRef.current) return;
      const current = sessionRef.current;
      if (!current.book || !current.chapter || current.status !== "playing") return;
      if (paragraphIndex + 1 < current.chapter.content.length) {
        speakAtRef.current(current, paragraphIndex + 1);
        return;
      }
      if (!current.autoNext || current.chapter.number >= current.book.totalChapters) {
        const completed = { ...current, status: "idle" as const, message: `Đã đọc hết chương ${current.chapter.number}.` };
        sessionRef.current = completed;
        setSession(completed);
        saveProgress(completed);
        return;
      }

      const nextNumber = current.chapter.number + 1;
      const loading = { ...current, status: "loading" as const, message: `Đang mở chương ${nextNumber}…` };
      sessionRef.current = loading;
      setSession(loading);
      navigate(`/truyen/${current.book.slug}/chuong-${nextNumber}?speech=1`);
      try {
        const nextChapter = await novelRepository.getChapter(current.book.id, nextNumber);
        if (!nextChapter || generation !== generationRef.current) return;
        speakAtRef.current({ ...current, chapter: nextChapter, paragraphIndex: 0 }, 0);
      } catch {
        const failed = { ...current, status: "error" as const, message: `Không thể tải chương ${nextNumber}.` };
        sessionRef.current = failed;
        setSession(failed);
      }
    };

    utterance.onerror = event => {
      if (generation !== generationRef.current || event.error === "canceled" || event.error === "interrupted") return;
      const failed = { ...sessionRef.current, status: "error" as const, message: "Giọng đọc đã bị trình duyệt dừng." };
      sessionRef.current = failed;
      setSession(failed);
    };
    window.speechSynthesis.speak(utterance);
  }, [navigate, saveProgress, scrollToParagraph, supported]);

  useEffect(() => {
    speakAtRef.current = speakAt;
  }, [speakAt]);

  const start = useCallback(({ book, chapter, paragraphIndex }: StartOptions) => {
    if (!supported || chapter.content.length === 0) return;
    const stored = progressStorage.getSpeech(book.id);
    const index = paragraphIndex ?? (stored?.chapterNumber === chapter.number ? stored.paragraphIndex : 0);
    const nextSession: SpeechSession = {
      status: "playing",
      book,
      chapter,
      paragraphIndex: Math.max(0, Math.min(index, chapter.content.length - 1)),
      rate: stored?.playbackRate ?? sessionRef.current.rate,
      autoNext: stored?.autoNext ?? sessionRef.current.autoNext,
      voiceURI: stored?.voiceURI ?? sessionRef.current.voiceURI
    };
    speakAt(nextSession, nextSession.paragraphIndex);
  }, [speakAt, supported]);

  const toggle = useCallback(() => {
    const current = sessionRef.current;
    if (!supported || !current.chapter || !current.book) return;
    if (current.status === "paused") {
      window.speechSynthesis.resume();
      setSession(value => ({ ...value, status: "playing" }));
      return;
    }
    if (current.status === "playing") {
      window.speechSynthesis.pause();
      const paused = { ...current, status: "paused" as const };
      sessionRef.current = paused;
      setSession(paused);
      saveProgress(paused);
      return;
    }
    speakAt(current, current.paragraphIndex);
  }, [saveProgress, speakAt, supported]);

  const stop = useCallback(() => {
    generationRef.current += 1;
    if (supported) window.speechSynthesis.cancel();
    setSleepTimerEndsAt(undefined);
    setSleepTimerRemaining(0);
    const stopped = { ...sessionRef.current, status: "idle" as const };
    sessionRef.current = stopped;
    setSession(stopped);
    saveProgress(stopped);
  }, [saveProgress, supported]);

  const moveParagraph = useCallback((delta: number) => {
    const current = sessionRef.current;
    if (!current.chapter) return;
    const nextIndex = Math.max(0, Math.min(current.chapter.content.length - 1, current.paragraphIndex + delta));
    speakAt(current, nextIndex);
  }, [speakAt]);

  const moveChapter = useCallback(async (delta: number) => {
    const current = sessionRef.current;
    if (!current.book || !current.chapter) return;
    const nextNumber = current.chapter.number + delta;
    if (nextNumber < 1 || nextNumber > current.book.totalChapters) return;
    generationRef.current += 1;
    window.speechSynthesis.cancel();
    setSession(value => ({ ...value, status: "loading", message: `Đang mở chương ${nextNumber}…` }));
    navigate(`/truyen/${current.book.slug}/chuong-${nextNumber}?speech=1`);
    const nextChapter = await novelRepository.getChapter(current.book.id, nextNumber);
    if (nextChapter) speakAt({ ...current, chapter: nextChapter, paragraphIndex: 0 }, 0);
  }, [navigate, speakAt]);

  const setRate = useCallback((rate: number) => {
    const current = { ...sessionRef.current, rate };
    sessionRef.current = current;
    setSession(current);
    saveProgress(current);
    if (current.status === "playing") speakAt(current, current.paragraphIndex);
  }, [saveProgress, speakAt]);

  const setVoice = useCallback((voiceURI: string) => {
    const current = { ...sessionRef.current, voiceURI };
    sessionRef.current = current;
    setSession(current);
    saveProgress(current);
    if (current.status === "playing") speakAt(current, current.paragraphIndex);
  }, [saveProgress, speakAt]);

  const setAutoNext = useCallback((autoNext: boolean) => {
    const current = { ...sessionRef.current, autoNext };
    sessionRef.current = current;
    setSession(current);
    saveProgress(current);
  }, [saveProgress]);

  const setSleepTimer = useCallback((minutes: number | null) => {
    if (minutes === null) {
      setSleepTimerEndsAt(undefined);
      setSleepTimerRemaining(0);
      return;
    }
    const remaining = Math.max(1, Math.round(minutes * 60));
    setSleepTimerEndsAt(Date.now() + remaining * 1000);
    setSleepTimerRemaining(remaining);
  }, []);

  useEffect(() => {
    if (!sleepTimerEndsAt) return;
    const updateTimer = () => {
      const remaining = Math.max(0, Math.ceil((sleepTimerEndsAt - Date.now()) / 1000));
      setSleepTimerRemaining(remaining);
      if (remaining > 0) return;

      generationRef.current += 1;
      if (supported) window.speechSynthesis.cancel();
      const stopped = {
        ...sessionRef.current,
        status: "idle" as const,
        message: "Đã dừng theo hẹn giờ ngủ."
      };
      sessionRef.current = stopped;
      setSession(stopped);
      saveProgress(stopped);
      setSleepTimerEndsAt(undefined);
    };
    updateTimer();
    const timerId = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(timerId);
  }, [saveProgress, sleepTimerEndsAt, supported]);

  useEffect(() => () => {
    generationRef.current += 1;
    if (supported) window.speechSynthesis.cancel();
  }, [supported]);

  const value = useMemo<SpeechReaderValue>(() => ({
    ...session,
    supported,
    voices,
    start,
    toggle,
    stop,
    moveParagraph,
    moveChapter,
    setRate,
    setVoice,
    setAutoNext,
    sleepTimerEndsAt,
    sleepTimerRemaining,
    setSleepTimer
  }), [session, supported, voices, start, toggle, stop, moveParagraph, moveChapter, setRate, setVoice, setAutoNext, sleepTimerEndsAt, sleepTimerRemaining, setSleepTimer]);

  return (
    <SpeechReaderContext.Provider value={value}>
      {children}
      <SpeechReaderPlayer value={value} />
    </SpeechReaderContext.Provider>
  );
}

export function useSpeechReader() {
  const value = useContext(SpeechReaderContext);
  if (!value) throw new Error("useSpeechReader must be used inside SpeechReaderProvider");
  return value;
}

function SpeechReaderPlayer({ value }: { value: SpeechReaderValue }) {
  const [expanded, setExpanded] = useState(false);
  if (!value.book || !value.chapter) return null;
  const percent = Math.round(((value.paragraphIndex + 1) / value.chapter.content.length) * 100);
  const sleepTime = value.sleepTimerRemaining > 0
    ? `${Math.floor(value.sleepTimerRemaining / 60)}:${String(value.sleepTimerRemaining % 60).padStart(2, "0")}`
    : undefined;
  return (
    <>
      <div className="speech-player" data-status={value.status}>
        <button className="speech-play" onClick={value.toggle} aria-label={value.status === "playing" ? "Tạm dừng giọng đọc" : "Tiếp tục giọng đọc"}>
          {value.status === "playing" ? "Ⅱ" : "▶"}
        </button>
        <button onClick={() => value.moveParagraph(-1)} aria-label="Đoạn trước">−1</button>
        <button className="speech-title" onClick={() => setExpanded(true)}>
          <strong>{value.book.title} · Chương {value.chapter.number}</strong>
          <small>{value.message ?? `Đoạn ${value.paragraphIndex + 1}/${value.chapter.content.length}`}{sleepTime ? ` · Ngủ sau ${sleepTime}` : ""}</small>
        </button>
        <button onClick={() => value.moveParagraph(1)} aria-label="Đoạn sau">+1</button>
        <button className="speech-close" onClick={value.stop} aria-label="Dừng giọng đọc">×</button>
        <i style={{ width: `${percent}%` }} />
      </div>
      {expanded && (
        <>
          <button className="sheet-backdrop" onClick={() => setExpanded(false)} aria-label="Đóng cài đặt giọng đọc" />
          <aside className="speech-sheet">
            <div className="sheet-head"><span>GIỌNG ĐỌC THIẾT BỊ</span><button onClick={() => setExpanded(false)}>⌄</button></div>
            <h2>{value.book.title}</h2>
            <p>Chương {value.chapter.number} · đoạn {value.paragraphIndex + 1}/{value.chapter.content.length}</p>
            <div className="speech-main-controls">
              <button onClick={() => value.moveChapter(-1)}>↤<small>Chương trước</small></button>
              <button onClick={() => value.moveParagraph(-1)}>−1<small>Đoạn trước</small></button>
              <button className="sheet-play" onClick={value.toggle}>{value.status === "playing" ? "Ⅱ" : "▶"}</button>
              <button onClick={() => value.moveParagraph(1)}>+1<small>Đoạn sau</small></button>
              <button onClick={() => value.moveChapter(1)}>↦<small>Chương sau</small></button>
            </div>
            <label>Tốc độ
              <select value={value.rate} onChange={event => value.setRate(Number(event.target.value))}>
                {[0.75, 1, 1.25, 1.5, 1.75, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
              </select>
            </label>
            <label>Giọng tiếng Việt
              <select value={value.voiceURI ?? ""} onChange={event => value.setVoice(event.target.value)}>
                <option value="">Mặc định của thiết bị</option>
                {value.voices.map(voice => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name}</option>)}
              </select>
            </label>
            <button className="speech-option" onClick={() => value.setAutoNext(!value.autoNext)}>
              <span>Tự chuyển chương</span><strong>{value.autoNext ? "ON" : "OFF"}</strong>
            </button>
            <label>Hẹn giờ dừng
              <select
                aria-label="Hẹn giờ dừng nghe"
                value={value.sleepTimerEndsAt ? "active" : "off"}
                onChange={event => {
                  if (event.target.value === "off") value.setSleepTimer(null);
                  else value.setSleepTimer(Number(event.target.value));
                }}
              >
                <option value="off">Tắt</option>
                {value.sleepTimerEndsAt && <option value="active">Còn {sleepTime}</option>}
                <option value="15">15 phút</option>
                <option value="30">30 phút</option>
                <option value="45">45 phút</option>
                <option value="60">60 phút</option>
              </select>
            </label>
            <button className="speech-stop" onClick={() => { value.stop(); setExpanded(false); }}>Dừng nghe</button>
          </aside>
        </>
      )}
    </>
  );
}
