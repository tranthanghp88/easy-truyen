import { useEffect, useRef, useState, useCallback } from "react";
import type { AudioProgress, Book, Chapter } from "../types/models";
import { progressStorage } from "../services/storage";

export function AudioPlayer({
  book,
  chapter,
  initial,
  onClose,
  onEnded,
  onPrev,
  onNext
}: {
  book: Book;
  chapter: Chapter;
  initial: AudioProgress;
  onClose: () => void;
  onEnded: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(initial.currentTime);
  const [rate, setRate] = useState(initial.playbackRate);
  const [autoNext, setAutoNext] = useState(initial.autoNext);
  const [expanded, setExpanded] = useState(false);

  const lastSavedTime = useRef(0);
  const duration = chapter.audio?.duration ?? initial.duration;

  // Mutable ref keeping the latest state values for timer and cleanup saves
  const stateRef = useRef({ current, rate, autoNext, playing });
  useEffect(() => {
    stateRef.current = { current, rate, autoNext, playing };
  }, [current, rate, autoNext, playing]);

  // endedRef to ensure onEnded is only called once per playback end
  const endedRef = useRef(false);

  useEffect(() => {
    endedRef.current = false;
  }, [chapter.id]);

  useEffect(() => {
    if (playing && current < duration) {
      endedRef.current = false;
    }
  }, [playing, current, duration]);

  useEffect(() => {
    endedRef.current = false;
  }, [autoNext]);

  const triggerEnded = useCallback(() => {
    if (!endedRef.current) {
      endedRef.current = true;
      setPlaying(false);
      if (autoNext) {
        onEnded();
      }
    }
  }, [autoNext, onEnded]);

  // Save persistent player preferences (playbackRate and autoNext)
  useEffect(() => {
    progressStorage.savePlayerSettings({ playbackRate: rate, autoNext });
  }, [rate, autoNext]);

  // Audio playing simulation interval
  useEffect(() => {
    if (!playing) return;
    const timerId = window.setInterval(() => {
      const { current: c, rate: r } = stateRef.current;
      const next = Math.min(duration, c + r);
      setCurrent(next);
      if (next >= duration) {
        clearInterval(timerId);
        triggerEnded();
      }
    }, 1000);
    return () => clearInterval(timerId);
  }, [playing, duration, triggerEnded]);

  // Throttled localStorage save function
  const saveAudioProgress = useCallback((force = false) => {
    const { current: c, rate: r, autoNext: a } = stateRef.current;
    const now = Date.now();
    if (force || now - lastSavedTime.current > 5000 || c >= duration) {
      progressStorage.saveAudio({
        bookId: book.id,
        chapterNumber: chapter.number,
        currentTime: c,
        duration,
        playbackRate: r,
        autoNext: a,
        updatedAt: new Date().toISOString()
      });
      lastSavedTime.current = now;
    }
  }, [book.id, chapter.number, duration]);

  // Effect 1: Throttled saves on current time changes
  useEffect(() => {
    saveAudioProgress(false);
  }, [current, saveAudioProgress]);

  // Effect 2: Immediate saves when playing state, rate, or autoNext changes
  useEffect(() => {
    saveAudioProgress(true);
  }, [playing, rate, autoNext, saveAudioProgress]);

  // Effect 3: Ensure final save on unmount or chapter transitions
  useEffect(() => {
    return () => {
      const { current: c, rate: r, autoNext: a } = stateRef.current;
      progressStorage.saveAudio({
        bookId: book.id,
        chapterNumber: chapter.number,
        currentTime: c,
        duration,
        playbackRate: r,
        autoNext: a,
        updatedAt: new Date().toISOString()
      });
    };
  }, [book.id, chapter.number, duration]);

  const seek = (delta: number) => {
    const next = Math.max(0, Math.min(duration, stateRef.current.current + delta));
    setCurrent(next);
    if (next < duration) {
      endedRef.current = false;
    }
    if (next >= duration) {
      setPlaying(false);
    }
  };

  const handleManualSeek = (val: number) => {
    setCurrent(val);
    if (val < duration) {
      endedRef.current = false;
    }
    if (val >= duration) {
      setPlaying(false);
    }
  };

  const handlePlayPause = () => {
    if (current >= duration) {
      setCurrent(0);
      endedRef.current = false;
      setPlaying(true);
    } else {
      setPlaying(!playing);
    }
  };

  return (
    <>
      <div className="audio-player v2-player final-player">
        <button
          className="play"
          aria-label={playing ? "Tạm dừng" : "Phát"}
          onClick={handlePlayPause}
        >
          {playing ? "Ⅱ" : "▶"}
        </button>

        <button
          className="mobile-seek-button seek-back"
          aria-label="Lùi 15 giây"
          onClick={() => seek(-15)}
        >
          −15
        </button>

        <div
          role="button"
          tabIndex={0}
          className="audio-title"
          onClick={() => setExpanded(true)}
          onKeyDown={e => {
            if (e.key === "Enter" || e.key === " ") {
              setExpanded(true);
            }
          }}
        >
          <span>ĐANG NGHE · AUTO NEXT {autoNext ? "ON" : "OFF"}</span>
          <strong>{book.title} · Chương {chapter.number}</strong>
          <small>{formatTime(current)}</small>
        </div>

        <span className="time">{formatTime(current)}</span>

        <input
          className="real-audio-seek"
          aria-label="Tiến độ audio"
          type="range"
          min="0"
          max={duration}
          value={current}
          onChange={e => handleManualSeek(Number(e.target.value))}
        />

        <span className="time">{formatTime(duration)}</span>

        <button
          className="mobile-seek-button seek-forward"
          aria-label="Tới 15 giây"
          onClick={() => seek(15)}
        >
          +15
        </button>

        <button
          className="speed mobile-hide"
          onClick={() => setRate(rate === 2 ? 0.75 : rate + 0.25)}
        >
          {rate}×
        </button>

        <button className="mobile-hide" aria-label="Âm lượng">◖)))</button>

        <button
          className={`auto-next-button mobile-hide ${autoNext ? "on" : ""}`}
          onClick={() => setAutoNext(!autoNext)}
        >
          Auto Next {autoNext ? "ON" : "OFF"}
        </button>

        <button className="player-close mobile-hide" onClick={onClose} aria-label="Đóng trình phát">×</button>
      </div>

      {expanded && (
        <>
          <button
            className="sheet-backdrop"
            aria-label="Đóng expanded player"
            onClick={() => setExpanded(false)}
          />
          <aside className="audio-sheet">
            <div className="sheet-handle" />
            <div className="sheet-head">
              <span>ĐANG NGHE</span>
              <button onClick={() => setExpanded(false)} aria-label="Thu nhỏ">⌄</button>
            </div>
            <h2>{book.title}</h2>
            <p>Chương {chapter.number} · {chapter.title}</p>

            <input
              className="sheet-range"
              aria-label="Tiến độ nhạc"
              type="range"
              min="0"
              max={duration}
              value={current}
              onChange={e => handleManualSeek(Number(e.target.value))}
            />

            <div className="sheet-time">
              <span>{formatTime(current)}</span>
              <span>{formatTime(duration)}</span>
            </div>

            <div className="sheet-main-controls">
              <button disabled={!onPrev} onClick={onPrev}>
                ↤<small>Chương trước</small>
              </button>
              <button onClick={() => seek(-15)} aria-label="Lùi 15 giây">
                −15<small>15 giây</small>
              </button>
              <button
                className="sheet-play"
                onClick={() => setPlaying(!playing)}
                aria-label={playing ? "Tạm dừng" : "Phát"}
              >
                {playing ? "Ⅱ" : "▶"}
              </button>
              <button onClick={() => seek(15)} aria-label="Tới 15 giây">
                +15<small>15 giây</small>
              </button>
              <button disabled={!onNext} onClick={onNext}>
                ↦<small>Chương sau</small>
              </button>
            </div>

            <div className="sheet-options">
              <button onClick={() => setRate(rate === 2 ? 0.75 : rate + 0.25)}>
                <span>Tốc độ</span>
                <strong>{rate}×</strong>
              </button>
              <button onClick={() => setAutoNext(!autoNext)}>
                <span>Auto Next</span>
                <strong className={autoNext ? "on" : ""}>{autoNext ? "ON" : "OFF"}</strong>
              </button>
            </div>
          </aside>
        </>
      )}
    </>
  );
}

export const formatTime = (value: number) => {
  return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
};
