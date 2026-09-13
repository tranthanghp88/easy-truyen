import { useEffect, useRef, useState } from "react";
import { MAX_PACKAGE_BYTES, validateTransfer, validateAttempt, type TransferAttempt, type TransferPackage } from "../../supabase/functions/_shared/transfer";
import { clearTransfer, loadTransfer, saveTransfer, sendTransfer } from "../services/transferClient";
import { novelRepository } from "../data/repository";
import { PublisherClientError } from "../services/publisherClient";

export function TransferImport({ owner, token }: { owner: string; token: string }) {
  const [pkg, setPackage] = useState<TransferPackage>();
  const [pending, setPending] = useState<TransferAttempt>();
  const [revision, setRevision] = useState<number>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [conflict, setConflict] = useState(false);
  const active = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    loadTransfer(owner).then(async saved => {
      if (saved) await validateAttempt(saved);
      if (!mounted.current) return;
      if (saved) { setPending(saved); setPackage(saved.package); setRevision(saved.expectedRevision); setMessage("Có yêu cầu chưa xác nhận. Bấm Tiếp tục để khôi phục."); }
      setReady(true);
    }).catch(() => { if (mounted.current) setMessage("Không đọc được yêu cầu đã lưu. Hãy kiểm tra quyền lưu trữ của trình duyệt."); });
    return () => { mounted.current = false; controller.current?.abort(); };
  }, [owner]);
  async function select(file?: File) {
    if (!file || active.current || pending) return;
    active.current = true; setBusy(true); setMessage(""); setPackage(undefined); setRevision(undefined);
    try {
      if (file.size > MAX_PACKAGE_BYTES) throw new Error("Gói vượt giới hạn 128 MiB");
      const selected = await validateTransfer(JSON.parse(await file.text()));
      novelRepository.invalidateBook(selected.book.slug);
      const books = await novelRepository.listBooks();
      if (books.some(book => book.slug === selected.book.slug && book.id !== selected.book.id)) throw new Error("Slug đã thuộc về truyện khác");
      const existing = books.find(book => book.id === selected.book.id);
      if (existing && existing.slug !== selected.book.slug) throw new Error("ID nguồn đã xuất bản với slug khác");
      const current = existing ? (await (novelRepository as unknown as { getBookManifest(slug: string, bypassCache: boolean): Promise<{ revision: number }> }).getBookManifest(existing.slug, true)).revision : 0;
      await validateAttempt({ requestId: crypto.randomUUID(), expectedRevision: current, package: selected });
      if (mounted.current) { setPackage(selected); setRevision(current); }
    } catch (error) { if (mounted.current) setMessage(error instanceof Error ? error.message : "Gói không hợp lệ"); }
    finally { active.current = false; if (mounted.current) setBusy(false); }
  }
  async function publish() {
    if (active.current || !pkg || revision === undefined) return;
    active.current = true; setBusy(true); setConflict(false);
    controller.current = new AbortController();
    try {
      const attempt = pending || { requestId: crypto.randomUUID(), expectedRevision: revision, package: pkg };
      // Browser lock prevents another tab from replacing an unresolved logical operation.
      await navigator.locks.request(`publisher:${owner}`, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Một tab khác đang xuất bản. Hãy tiếp tục tại tab đó.");
        const saved = await loadTransfer(owner);
        if (saved && saved.requestId !== attempt.requestId) throw new Error("Có yêu cầu khác đang chờ; tải lại trang để khôi phục.");
        await saveTransfer(owner, attempt);
        if (!mounted.current) return;
        setPending(attempt);
        const outcome = await sendTransfer(attempt, token, controller.current!.signal, count => { if (mounted.current) setMessage(`Đã gửi ${count}/${pkg.chapters.length} chương. Có thể tiếp tục nếu kết nối gián đoạn.`); });
        if (!mounted.current) return;
        await clearTransfer(owner);
        novelRepository.invalidateBook(outcome.slug);
        setPending(undefined); setPackage(undefined); setRevision(undefined);
        setMessage(`Xuất bản thành công: ${pkg.book.title}. Phiên bản ${outcome.revision}.`);
      });
    } catch (error) {
      if (mounted.current) { setMessage(error instanceof Error ? error.message : "Không xác nhận được kết quả"); setConflict(error instanceof PublisherClientError && error.code === "CONFLICT"); }
    } finally { active.current = false; if (mounted.current) setBusy(false); }
  }
  async function dismissConflict() {
    if (active.current || !pending) return;
    try {
      await navigator.locks.request(`publisher:${owner}`, async () => {
        const current = await loadTransfer(owner);
        if (current && current.requestId !== pending.requestId) throw new Error("Yêu cầu đã thay đổi ở tab khác. Hãy tải lại trang.");
        await clearTransfer(owner);
        if (!mounted.current) return;
        setPending(undefined); setPackage(undefined); setRevision(undefined); setConflict(false);
        setMessage("Hãy chọn lại gói để xem phiên bản mới trước khi xuất bản.");
      });
    } catch (error) { if (mounted.current) setMessage(error instanceof Error ? error.message : "Không thể đóng yêu cầu"); }
  }
  return <section className="pub-card" aria-label="Nhập truyện từ a01">
    <h2>Nhập truyện từ a01</h2>
    <p>Chọn gói truyện đã xuất từ a01. Các chương đã có được cập nhật; chương không có trong gói được giữ nguyên.</p>
    <input aria-label="Gói truyện a01" type="file" accept=".json,application/json" disabled={!ready || busy || !!pending} onChange={e => void select(e.target.files?.[0])} />
    {pkg && <dl>
      <dt>Truyện</dt><dd>{pkg.book.title} — {pkg.book.author}</dd>
      <dt>Slug</dt><dd>{pkg.book.slug}</dd><dt>ID nguồn</dt><dd>{pkg.source.bookId}</dd>
      <dt>Khoảng chương</dt><dd>{pkg.chapters[0].number}–{pkg.chapters.at(-1)?.number}</dd>
      <dt>Số chương</dt><dd>{pkg.chapters.length}</dd>
      <dt>Chương đầu / cuối</dt><dd>{pkg.chapters[0].title} / {pkg.chapters.at(-1)?.title}</dd>
      <dt>Ảnh bìa</dt><dd>{revision ? "Giữ ảnh hiện tại" : "Bìa chữ"}</dd>
      <dt>Hành động</dt><dd>{revision ? "Cập nhật truyện hiện có" : "Tạo truyện mới"}</dd>
      <dt>Revision hiện tại</dt><dd>{revision}</dd>
      <dt>Expected revision</dt><dd>{revision}</dd>
    </dl>}
    <p role="status">{message}</p>
    {pkg && !conflict && <button type="button" className="primary-button" disabled={!ready || busy || revision === undefined} onClick={() => void publish()}>{busy ? "Đang xuất bản…" : pending ? "Tiếp tục / Thử lại" : "Xuất bản truyện đã chọn"}</button>}
    {conflict && <button type="button" onClick={() => void dismissConflict()}>Đóng yêu cầu xung đột và chọn lại</button>}
  </section>;
}
