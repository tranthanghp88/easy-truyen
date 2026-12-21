import { TransferImport } from "../components/TransferImport";
import React, { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import { deleteBook, deleteChapter, publishBook, PublisherClientError } from "../services/publisherClient";
import { convertTextToParagraphs } from "../publishing/contracts";
import { novelRepository } from "../data/repository";
import type { PublishBookCommand, PublishBookResult } from "../publishing/contracts";
import type { Book, ChapterMetadata } from "../types/models";

interface ChapterInput {
  number: number;
  title: string;
  content: string;
}

interface HasGetBookManifest {
  getBookManifest(slug: string, bypassCache: boolean): Promise<{
    revision: number;
    book: {
      title: string;
      author: string;
      description: string;
      status: "ongoing" | "completed";
      tags: string[];
      totalChapters: number;
      chapterCount?: number;
      color: string;
    };
  }>;
}

interface PendingPublish {
  fingerprint: string;
  command: PublishBookCommand;
}

const UiIcon = ({ name }: { name: "plus" | "upload" | "search" | "edit" | "trash" | "book" }) => {
  const paths = {
    plus: <><path d="M12 5v14M5 12h14" /></>,
    upload: <><path d="M12 16V4m0 0L7 9m5-5 5 5" /><path d="M5 15v4h14v-4" /></>,
    search: <><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></>,
    edit: <><path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" /><path d="m14 7 3 3" /></>,
    trash: <><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7" /><path d="M10 11v5m4-5v5" /></>,
    book: <><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z" /><path d="M8 17h11" /></>,
  };
  return <svg className="publisher-ui-icon" viewBox="0 0 24 24" aria-hidden="true">{paths[name]}</svg>;
};

async function fingerprintCover(file: File | null): Promise<string | null> {
  if (!file) return null;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

export const PublishStoryPage: React.FC = () => {
  const { session, user, status } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [mode, setMode] = useState<"create" | "update">("create");
  const [view, setView] = useState<"manage" | "form" | "import">("manage");
  const [booksList, setBooksList] = useState<Book[]>([]);
  const [selectedBookId, setSelectedBookId] = useState<string>("");
  const [bookSearch, setBookSearch] = useState("");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [chapterDeleteTarget, setChapterDeleteTarget] = useState<{ number: number; title: string } | null>(null);

  // Metadata states
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [description, setDescription] = useState("");
  const [bookStatus, setBookStatus] = useState<"ongoing" | "completed">("ongoing");
  const [tags, setTags] = useState("");
  const [coverFile, setCoverFile] = useState<File | null>(null);

  // Chapter editor states
  const [chapters, setChapters] = useState<ChapterInput[]>([
    { number: 1, title: "", content: "" }
  ]);
  const [existingChapterNumbers, setExistingChapterNumbers] = useState<number[]>([]);
  const [existingChapters, setExistingChapters] = useState<ChapterMetadata[]>([]);
  const [editingChapterNumber, setEditingChapterNumber] = useState<number | "new">("new");
  const [chapterSearch, setChapterSearch] = useState("");
  const [chapterPickerOpen, setChapterPickerOpen] = useState(false);

  const [expectedRevision, setExpectedRevision] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [publishedResult, setPublishedResult] = useState<PublishBookResult | null>(null);

  const isAdmin = user?.app_metadata?.role === "admin";
  const createBookIdRef = useRef(globalThis.crypto.randomUUID());
  const pendingPublishRef = useRef<PendingPublish | null>(null);
  const pendingDeleteRef = useRef<{ bookId: string; revision: number; requestId: string } | null>(null);
  const pendingChapterDeleteRef = useRef<{ bookId: string; chapterNumber: number; revision: number; requestId: string } | null>(null);
  const filteredBooks = useMemo(() => {
    const query = bookSearch.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi");
    if (!query) return booksList;
    return booksList.filter((book) => `${book.title} ${book.author} ${book.slug}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi").includes(query));
  }, [bookSearch, booksList]);
  const currentChapterMetadata = useMemo(() => (
    typeof editingChapterNumber === "number"
      ? existingChapters.find((chapter) => chapter.number === editingChapterNumber)
      : undefined
  ), [editingChapterNumber, existingChapters]);
  const currentChapterLabel = currentChapterMetadata
    ? `Chương ${currentChapterMetadata.number} — ${currentChapterMetadata.title}`
    : "";
  const filteredChapterOptions = useMemo(() => {
    const rawQuery = chapterSearch === currentChapterLabel ? "" : chapterSearch.trim();
    const query = rawQuery.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi");
    if (query) {
      return existingChapters.filter((chapter) => {
        const searchable = `chuong ${chapter.number} ${chapter.number} ${chapter.title}`
          .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi");
        return searchable.includes(query);
      }).slice(0, 8);
    }
    const currentIndex = typeof editingChapterNumber === "number"
      ? existingChapters.findIndex((chapter) => chapter.number === editingChapterNumber)
      : 0;
    const start = Math.max(0, Math.min(currentIndex - 2, existingChapters.length - 5));
    return existingChapters.slice(start, start + 5);
  }, [chapterSearch, currentChapterLabel, editingChapterNumber, existingChapters]);
  const currentChapterIndex = typeof editingChapterNumber === "number"
    ? existingChapters.findIndex((chapter) => chapter.number === editingChapterNumber)
    : -1;
  const previousChapter = currentChapterIndex > 0 ? existingChapters[currentChapterIndex - 1] : undefined;
  const nextChapter = currentChapterIndex >= 0 && currentChapterIndex < existingChapters.length - 1
    ? existingChapters[currentChapterIndex + 1]
    : undefined;

  // Load books list for update mode
  useEffect(() => {
    if (status === "authenticated" && isAdmin && view === "manage") {
      novelRepository.listBooks()
        .then((books) => {
          setBooksList(books);
        })
        .catch(() => {
          setErrorMsg("Không thể tải danh sách truyện hiện có từ máy chủ.");
        });
    }
  }, [status, isAdmin, view]);

  // Handle selected book change in update mode
  const handleBookSelect = async (bookId: string) => {
    setSelectedBookId(bookId);
    setErrorMsg(null);
    setSuccessMsg(null);
    setPublishedResult(null);
    setShowDeleteConfirm(false);
    setDeleteConfirmText("");
    pendingDeleteRef.current = null;
    setChapterDeleteTarget(null);
    pendingChapterDeleteRef.current = null;

    if (!bookId) {
      // Clear form
    pendingPublishRef.current = null;
    if (!bookId) createBookIdRef.current = globalThis.crypto.randomUUID();

      setTitle("");
      setAuthor("");
      setDescription("");
      setBookStatus("ongoing");
      setTags("");
      setChapters([{ number: 1, title: "", content: "" }]);
      setExistingChapterNumbers([]);
      setExistingChapters([]);
      setEditingChapterNumber("new");
      setChapterSearch("");
      setChapterPickerOpen(false);
      setExpectedRevision(undefined);
      return;
    }

    const selectedBook = booksList.find((b) => b.id === bookId);
    if (!selectedBook) return;

    setIsLoading(true);
    try {
      // Fetch book manifest to fill fields and get current revision
      const repo = novelRepository as unknown as HasGetBookManifest;
      const manifest = await repo.getBookManifest(selectedBook.slug, true);
      setTitle(manifest.book.title || "");
      setAuthor(manifest.book.author || "");
      setDescription(manifest.book.description || "");
      setBookStatus(manifest.book.status || "ongoing");
      setTags(Array.isArray(manifest.book.tags) ? manifest.book.tags.join(", ") : "");
      setExpectedRevision(manifest.revision || 1);

      const chapterPage = await novelRepository.listChapters(bookId, { offset: 0, limit: Math.max(1, (manifest.book.chapterCount ?? manifest.book.totalChapters) || 1) });
      const chapterMetadata = [...chapterPage.items].sort((a, b) => a.number - b.number);
      const numbers = chapterMetadata.map((chapter) => chapter.number);
      setExistingChapters(chapterMetadata);
      setExistingChapterNumbers(numbers);
      const firstNumber = numbers[0];
      if (firstNumber) {
        const existingChapter = await novelRepository.getChapter(bookId, firstNumber);
        if (existingChapter) {
          setEditingChapterNumber(firstNumber);
          setChapterSearch(`Chương ${firstNumber} — ${existingChapter.title}`);
          setChapters([{ number: firstNumber, title: existingChapter.title, content: existingChapter.content.join("\n\n") }]);
        }
      } else {
        const nextNum = (manifest.book.totalChapters || 0) + 1;
        setEditingChapterNumber("new");
        setChapterSearch("");
        setChapters([{ number: nextNum, title: "", content: "" }]);
      }
    } catch (err: unknown) {
      setErrorMsg("Lỗi khi tải chi tiết truyện: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    const requestedMode = searchParams.get("mode");
    const requestedBookId = searchParams.get("bookId");
    if (requestedMode === "update" && requestedBookId && booksList.some((book) => book.id === requestedBookId)) {
      const timer = window.setTimeout(() => {
        setMode("update");
        setView("form");
        void handleBookSelect(requestedBookId);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booksList, searchParams]);

  const handleExistingChapterSelect = async (value: string) => {
    if (value === "new") {
      const nextNum = existingChapterNumbers.length > 0 ? Math.max(...existingChapterNumbers) + 1 : 1;
      setEditingChapterNumber("new");
      setChapterSearch("");
      setChapterPickerOpen(false);
      setChapters([{ number: nextNum, title: "", content: "" }]);
      return;
    }
    const number = Number(value);
    if (!selectedBookId || !Number.isInteger(number)) return;
    setIsLoading(true);
    try {
      const chapter = await novelRepository.getChapter(selectedBookId, number);
      if (chapter) {
        setEditingChapterNumber(number);
        setChapterSearch(`Chương ${number} — ${chapter.title}`);
        setChapterPickerOpen(false);
        setChapters([{ number, title: chapter.title, content: chapter.content.join("\n\n") }]);
      }
    } catch (err: unknown) {
      setErrorMsg("Không thể tải nội dung chương: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddChapter = () => {
    const nextNum = chapters.length > 0
      ? Math.max(...chapters.map((c) => c.number)) + 1
      : 1;
    setChapters([...chapters, { number: nextNum, title: "", content: "" }]);
  };

  const handleRemoveChapter = (index: number) => {
    const nextChapters = [...chapters];
    nextChapters.splice(index, 1);
    setChapters(nextChapters);
  };

  const handleChapterFieldChange = (index: number, field: keyof ChapterInput, value: string | number) => {
    const nextChapters = [...chapters];
    nextChapters[index] = {
      ...nextChapters[index],
      [field]: value
    };
    setChapters(nextChapters);
  };

  const startEdit = (bookId: string) => {
    setMode("update");
    setView("form");
    void handleBookSelect(bookId);
  };

  const prepareDelete = async (book: Book) => {
    setIsLoading(true); setErrorMsg(null); setSuccessMsg(null);
    try {
      const repo = novelRepository as unknown as HasGetBookManifest;
      const manifest = await repo.getBookManifest(book.slug, true);
      setSelectedBookId(book.id);
      setExpectedRevision(manifest.revision || 1);
      setDeleteConfirmText("");
      setShowDeleteConfirm(true);
      pendingDeleteRef.current = null;
    } catch (err: unknown) {
      setErrorMsg("Không thể tải revision mới nhất: " + (err instanceof Error ? err.message : String(err)));
    } finally { setIsLoading(false); }
  };

  const handleDeleteBook = async () => {
    const selectedBook = booksList.find((book) => book.id === selectedBookId);
    if (!session?.access_token || !selectedBook || expectedRevision === undefined) return;
    if (deleteConfirmText !== selectedBook.title) {
      setErrorMsg("Hãy nhập đúng tên truyện để xác nhận xóa.");
      return;
    }
    setIsLoading(true); setErrorMsg(null); setSuccessMsg(null);
    try {
      const pending = pendingDeleteRef.current;
      const requestId = pending?.bookId === selectedBook.id && pending.revision === expectedRevision ? pending.requestId : crypto.randomUUID();
      pendingDeleteRef.current = { bookId: selectedBook.id, revision: expectedRevision, requestId };
      await deleteBook(selectedBook.id, expectedRevision, session.access_token, requestId);
      pendingDeleteRef.current = null;
      novelRepository.invalidateBook(selectedBook.slug);
      setBooksList((books) => books.filter((book) => book.id !== selectedBook.id));
      await handleBookSelect("");
      setSuccessMsg(`Đã xóa truyện “${selectedBook.title}”.`);
    } catch (err: unknown) {
      if (err instanceof PublisherClientError && err.code === "CONFLICT") setErrorMsg("Truyện đã thay đổi. Hãy chọn lại truyện trước khi xóa.");
      else setErrorMsg("Không thể xóa truyện: " + (err instanceof Error ? err.message : String(err)));
    } finally { setIsLoading(false); }
  };

  const handleDeleteChapter = async () => {
    if (!session?.access_token || !selectedBookId || expectedRevision === undefined || !chapterDeleteTarget || isLoading) return;
    const selectedBook = booksList.find((book) => book.id === selectedBookId);
    if (!selectedBook) return;
    setIsLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const pending = pendingChapterDeleteRef.current;
      const requestId = pending?.bookId === selectedBookId && pending.chapterNumber === chapterDeleteTarget.number && pending.revision === expectedRevision
        ? pending.requestId
        : crypto.randomUUID();
      pendingChapterDeleteRef.current = { bookId: selectedBookId, chapterNumber: chapterDeleteTarget.number, revision: expectedRevision, requestId };
      await deleteChapter(selectedBookId, chapterDeleteTarget.number, expectedRevision, session.access_token, requestId);
      pendingChapterDeleteRef.current = null;
      const deletedLabel = `Chương ${chapterDeleteTarget.number}${chapterDeleteTarget.title ? `: ${chapterDeleteTarget.title}` : ""}`;
      setChapterDeleteTarget(null);
      novelRepository.invalidateBook(selectedBook.slug);
      await handleBookSelect(selectedBookId);
      setBooksList(await novelRepository.listBooks());
      setSuccessMsg(`Đã xóa ${deletedLabel}.`);
    } catch (err: unknown) {
      if (err instanceof PublisherClientError && err.code === "CONFLICT") {
        pendingChapterDeleteRef.current = null;
        setChapterDeleteTarget(null);
        novelRepository.invalidateBook(selectedBook.slug);
        await handleBookSelect(selectedBookId);
        setErrorMsg("Truyện đã thay đổi ở nơi khác. Danh sách chương đã được tải lại; hãy chọn chương và thử lại.");
      } else {
        setErrorMsg("Không thể xóa chương: " + (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      setIsLoading(false);
    }
  };
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setPublishedResult(null);

    if (!session?.access_token) {
      setErrorMsg("Bạn chưa đăng nhập hoặc phiên làm việc đã hết hạn.");
      return;
    }

    if (!title.trim() || !author.trim()) {
      setErrorMsg("Vui lòng điền đầy đủ Tên truyện và Tác giả.");
      return;
    }

    if (mode === "create" && !coverFile) {
      setErrorMsg("Ảnh bìa truyện là bắt buộc khi đăng truyện mới.");
      return;
    }

    if (chapters.length === 0) {
      setErrorMsg("Cần đăng ít nhất một chương.");
      return;
    }

    for (const ch of chapters) {
      if (!ch.content.trim()) {
        setErrorMsg(`Nội dung chương ${ch.number} không được để trống.`);
        return;
      }
    }

    setIsLoading(true);
    try {
    if (mode === "update" && (!selectedBookId || expectedRevision === undefined)) {
      setErrorMsg("Vui lòng chọn lại truyện để tải revision mới nhất trước khi cập nhật.");
      return;
    }

      const mappedChapters = chapters.map((ch) => ({
        number: ch.number,
        title: ch.title.trim() || `Chương ${ch.number}`,
        content: convertTextToParagraphs(ch.content)
      }));

      const mappedTags = tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const bookId = mode === "create" ? createBookIdRef.current : selectedBookId;
      const commandBody = {
        mode,
        bookId,
        expectedRevision: mode === "update" ? expectedRevision : undefined,
        existingBookSlug: mode === "update"
          ? booksList.find((book) => book.id === selectedBookId)?.slug
          : undefined,
        book: {
          title: title.trim(),
          author: author.trim(),
          description: description.trim(),
          status: bookStatus,
          tags: mappedTags
        },
        chapters: mappedChapters
      };
      const fingerprint = JSON.stringify({
        ...commandBody,
        coverHash: await fingerprintCover(coverFile)
      });

      let command: PublishBookCommand;
      const pending = pendingPublishRef.current;
      if (pending) {
        if (pending.fingerprint !== fingerprint) {
          setErrorMsg(
            "Lần đăng trước chưa xác nhận kết quả nhưng biểu mẫu đã thay đổi. Hãy khôi phục dữ liệu cũ hoặc tải lại trang trước khi gửi yêu cầu mới."
          );
          return;
        }
        command = pending.command;
      } else {
        command = {
          requestId: globalThis.crypto.randomUUID(),
          ...commandBody
        };
        pendingPublishRef.current = { fingerprint, command };
      }

      const result = await publishBook(command, coverFile, session.access_token);
      setPublishedResult(result);
      setSuccessMsg(`Xuất bản thành công! ${mode === "create" ? "Truyện mới" : "Truyện"} đã được đăng với Revision ${result.revision}.`);

      // Invalidate novel repository cache
      novelRepository.invalidateBook(result.slug);

      // Clean up form states or prefill for next chapter if update
      if (mode === "create") {
        setTitle("");
        setAuthor("");
        setDescription("");
        setTags("");
        setCoverFile(null);
        setChapters([{ number: 1, title: "", content: "" }]);
        createBookIdRef.current = globalThis.crypto.randomUUID();
      } else {
        // Increment expected revision and prepare for next chapter
        setExpectedRevision(result.revision);
        setChapters([{ number: chapters[chapters.length - 1].number + 1, title: "", content: "" }]);
        setCoverFile(null);
      }

      pendingPublishRef.current = null;
      // Reload books list
      const books = await novelRepository.listBooks();
      setBooksList(books);

    } catch (err: unknown) {
      if (
        err instanceof PublisherClientError &&
        err.status > 0 &&
        err.status < 500 &&
        err.code !== "REQUEST_IN_PROGRESS" &&
        err.code !== "UNRESOLVED_PUBLISH"
      ) {
        pendingPublishRef.current = null;
      }

      if (err instanceof PublisherClientError) {
        if (err.code === "CONFLICT") {
          setErrorMsg("Lỗi xung đột phiên bản (Revision Conflict). Có vẻ như truyện đã được chỉnh sửa từ một phiên làm việc khác. Vui lòng chọn lại truyện để tải dữ liệu mới nhất.");
        } else if (err.code === "LOCK_CONFLICT") {
          setErrorMsg("Hệ thống đang ghi dữ liệu cho truyện này. Vui lòng thử lại sau vài giây.");
        } else if (err.code === "REQUEST_IN_PROGRESS") {
          setErrorMsg("Yêu cầu đăng truyện này vẫn đang được xử lý. Vui lòng đợi vài giây rồi bấm lại để kiểm tra kết quả.");
        } else {
          setErrorMsg(`Lỗi xuất bản (${err.code}): ${err.message}`);
        }
      } else {
        setErrorMsg("Lỗi hệ thống: " + (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      setIsLoading(false);
    }
  };

  const selectedBookForUpdate = booksList.find((book) => book.id === selectedBookId);

  // Protect route
  if (status === "initializing") {
    return (
      <div className="pub-loading-overlay">
        <div className="pub-spinner" />
        <p>Đang kiểm tra quyền truy cập...</p>
      </div>
    );
  }

  if (status !== "authenticated" || !isAdmin) {
    return (
      <div className="pub-access-denied">
        <h2>Không Có Quyền Truy Cập</h2>
        <p>Trang này chỉ dành cho quản trị viên (Admin) của hệ thống đọc truyện Easy Truyện. Vui lòng đăng nhập bằng tài khoản Admin để tiếp tục.</p>
        <button className="primary-button" type="button" onClick={() => navigate("/dang-nhap")}>
          Đến trang đăng nhập
        </button>
      </div>
    );
  }

  if (view === "import") {
    return <main className="pub-container publisher-workspace">
      <button type="button" className="publisher-back-link" onClick={() => setView("manage")}>← Quản lý truyện</button>
      <header className="publisher-subpage-header"><span className="publisher-eyebrow">NHẬP DỮ LIỆU</span><h1>Nhập truyện từ file</h1><p>Chọn gói JSON được xuất từ a01, kiểm tra thông tin rồi xuất bản.</p></header>
      {user && session && <TransferImport key={user.id} owner={user.id} token={session.access_token} />}
    </main>;
  }

  if (view === "manage") {
    return <main className="pub-container publisher-workspace">
      <section className="publisher-dashboard">
        <header className="publisher-dashboard-header">
          <div>
            <span className="publisher-eyebrow">THƯ VIỆN CỦA BẠN</span>
            <h1>Quản lý truyện</h1>
            <p>Quản lý nội dung đã xuất bản tại một nơi.</p>
          </div>
          <button type="button" className="publisher-back-link" onClick={() => navigate(-1)}>← Về trang trước</button>
        </header>
        {errorMsg && <div className="pub-alert pub-alert-danger">{errorMsg}</div>}
        {successMsg && <div className="pub-alert pub-alert-success">{successMsg}</div>}
        <div className="publisher-create-grid">
          <button type="button" className="publisher-create-card publisher-create-primary" onClick={() => { setMode("create"); void handleBookSelect(""); setView("form"); }}>
            <span className="publisher-create-icon"><UiIcon name="plus" /></span><span><strong>Đăng truyện mới</strong><small>Nhập nội dung thủ công</small></span><span className="publisher-card-arrow">→</span>
          </button>
          <button type="button" className="publisher-create-card" onClick={() => setView("import") }>
            <span className="publisher-create-icon"><UiIcon name="upload" /></span><span><strong>Nhập truyện từ file</strong><small>Tải lên gói JSON từ a01</small></span><span className="publisher-card-arrow">→</span>
          </button>
        </div>
        <div className="publisher-library-head">
          <div><h2>Truyện đã đăng</h2><span className="publisher-count-badge">{booksList.length}</span></div>
          <label className="publisher-search" htmlFor="book-search"><UiIcon name="search" /><input id="book-search" type="search" value={bookSearch} onChange={(e) => setBookSearch(e.target.value)} placeholder="Tìm tên, tác giả hoặc slug" /><span className="sr-only">Tìm truyện</span></label>
        </div>
        <div className="publisher-book-list" aria-label="Danh sách truyện đã đăng">
          {filteredBooks.length === 0 ? <div className="publisher-empty"><UiIcon name="book" /><h3>{booksList.length ? "Không tìm thấy truyện" : "Chưa có truyện nào"}</h3><p>{booksList.length ? "Thử một từ khóa khác." : "Đăng truyện mới hoặc nhập tệp để bắt đầu."}</p></div> : filteredBooks.map((book) => <article className="publisher-book-row" key={book.id}>
            <div className="publisher-book-cover">{/^https?:/.test(book.cover) ? <img src={book.cover} alt="" /> : <span>{book.title.trim().charAt(0).toUpperCase()}</span>}</div>
            <div className="publisher-book-info"><strong>{book.title}</strong><span>{book.author}</span><div><code>{book.slug}</code><span className="publisher-chapter-pill">{book.chapterCount ?? book.totalChapters} chương</span></div></div>
            <div className="publisher-book-actions">
              <button type="button" className="publisher-icon-button" aria-label={`Sửa ${book.title}`} title="Sửa hoặc cập nhật" onClick={() => startEdit(book.id)}><UiIcon name="edit" /></button>
              <button type="button" className="publisher-icon-button publisher-delete-icon" aria-label={`Xóa ${book.title}`} title="Xóa truyện" onClick={() => void prepareDelete(book)}><UiIcon name="trash" /></button>
            </div>
          </article>)}
        </div>
      </section>
      {showDeleteConfirm && selectedBookForUpdate && <div className="publisher-dialog-backdrop" role="presentation"><section className="publisher-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-dialog-title">
        <span className="publisher-dialog-icon"><UiIcon name="trash" /></span><h2 id="delete-dialog-title">Xóa truyện?</h2>
        <p>Toàn bộ chương của <strong>{selectedBookForUpdate.title}</strong> sẽ bị xóa khỏi website. Thao tác này không thể hoàn tác.</p>
        <label htmlFor="delete-confirm-title">Nhập tên truyện để xác nhận</label><input id="delete-confirm-title" className="pub-input" value={deleteConfirmText} onChange={(e) => setDeleteConfirmText(e.target.value)} autoComplete="off" placeholder={selectedBookForUpdate.title} />
        <div className="publisher-dialog-actions"><button type="button" className="publisher-cancel-button" onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText(""); }}>Hủy</button><button type="button" className="publisher-confirm-delete" disabled={isLoading || deleteConfirmText !== selectedBookForUpdate.title} onClick={() => void handleDeleteBook()}>Xóa vĩnh viễn</button></div>
      </section></div>}
      {isLoading && <div className="pub-loading-overlay"><div className="pub-spinner" /><p>Đang xử lý...</p></div>}
    </main>;
  }

  return (
    <div className="pub-container">
      <div className="pub-card">
        <button type="button" className="ghost-button" onClick={() => setView("manage")} style={{ marginBottom: "20px" }}>
          ← Quản lý truyện
        </button>
        <h1 className="pub-title">{mode === "create" ? "Đăng truyện mới" : "Sửa hoặc cập nhật truyện"}</h1>
        <p className="pub-subtitle">{mode === "create" ? "Đăng truyện thủ công lên hệ thống." : "Chỉnh thông tin hoặc cập nhật chương của truyện đã chọn."}</p>

        {errorMsg && <div className="pub-alert pub-alert-danger">{errorMsg}</div>}
        {successMsg && (
          <div className="pub-alert pub-alert-success">
            {successMsg}
            {publishedResult && (
              <div style={{ marginTop: "10px" }}>
                <button
                  className="small-primary"
                  type="button"
                  onClick={() => navigate(`/truyen/${publishedResult.slug}`)}
                  style={{ marginRight: "8px" }}
                >
                  Đọc truyện vừa đăng
                </button>
                <button className="small-ghost" type="button" onClick={() => setSuccessMsg(null)}>
                  Đóng
                </button>
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="pub-form">
          {mode === "update" && selectedBookId && existingChapterNumbers.length > 0 && (
            <div className="pub-group">
              <label htmlFor="chapter-edit-search">Chọn chương cần sửa</label>
              <div className="publisher-chapter-select-actions">
                <div className="publisher-chapter-picker">
                  <div className="publisher-chapter-search-field">
                    <UiIcon name="search" />
                    <input
                      id="chapter-edit-search"
                      type="search"
                      value={chapterSearch}
                      autoComplete="off"
                      placeholder="Tìm theo số hoặc tên chương…"
                      role="combobox"
                      aria-autocomplete="list"
                      aria-haspopup="listbox"
                      aria-expanded={chapterPickerOpen}
                      aria-controls="chapter-search-results"
                      onFocus={(event) => { setChapterPickerOpen(true); event.currentTarget.select(); }}
                      onBlur={() => setChapterPickerOpen(false)}
                      onChange={(event) => { setChapterSearch(event.target.value); setChapterPickerOpen(true); }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setChapterPickerOpen(false);
                        if (event.key === "Enter" && chapterPickerOpen && filteredChapterOptions[0]) {
                          event.preventDefault();
                          void handleExistingChapterSelect(String(filteredChapterOptions[0].number));
                        }
                      }}
                    />
                  </div>
                  {chapterPickerOpen && (
                    <div className="publisher-chapter-results" id="chapter-search-results" role="listbox">
                      {filteredChapterOptions.length > 0 ? filteredChapterOptions.map((chapter) => (
                        <button
                          type="button"
                          role="option"
                          aria-selected={chapter.number === editingChapterNumber}
                          className={chapter.number === editingChapterNumber ? "is-selected" : ""}
                          key={chapter.id}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void handleExistingChapterSelect(String(chapter.number))}
                        >
                          <strong>Chương {chapter.number}</strong>
                          <span>{chapter.title}</span>
                        </button>
                      )) : <p className="publisher-chapter-no-results">Không tìm thấy chương phù hợp.</p>}
                      <div className="publisher-chapter-results-footer">
                        <span>{existingChapters.length} chương · Nhập số chương để đến nhanh</span>
                        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => void handleExistingChapterSelect("new")}>＋ Thêm chương mới</button>
                      </div>
                    </div>
                  )}
                </div>
                <button type="button" className="publisher-chapter-step-button" disabled={!previousChapter || isLoading} onClick={() => previousChapter && void handleExistingChapterSelect(String(previousChapter.number))}>← Trước</button>
                <button type="button" className="publisher-chapter-step-button" disabled={!nextChapter || isLoading} onClick={() => nextChapter && void handleExistingChapterSelect(String(nextChapter.number))}>Sau →</button>
                {editingChapterNumber !== "new" && chapters[0] && (
                  <button
                    type="button"
                    className="publisher-delete-chapter-button"
                    disabled={isLoading}
                    onClick={() => setChapterDeleteTarget({ number: chapters[0].number, title: chapters[0].title })}
                  >
                    <UiIcon name="trash" />
                    Xóa chương {chapters[0].number}
                  </button>
                )}
              </div>
            </div>
          )}

          {(mode === "create" || selectedBookId) && (
            <>
              <div className="pub-row">
                <div className="pub-group">
                  <label htmlFor="title">Tên truyện</label>
                  <input
                    id="title"
                    type="text"
                    className="pub-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Nhập tên truyện..."
                    required
                  />
                </div>
                <div className="pub-group">
                  <label htmlFor="author">Tác giả</label>
                  <input
                    id="author"
                    type="text"
                    className="pub-input"
                    value={author}
                    onChange={(e) => setAuthor(e.target.value)}
                    placeholder="Nhập tên tác giả..."
                    required
                  />
                </div>
              </div>

              <div className="pub-group">
                <label htmlFor="description">Mô tả chi tiết</label>
                <textarea
                  id="description"
                  className="pub-textarea"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Nhập tóm tắt cốt truyện..."
                />
              </div>

              <div className="pub-row">
                <div className="pub-group">
                  <label htmlFor="status">Trạng thái</label>
                  <select
                    id="status"
                    className="pub-select"
                    value={bookStatus}
                    onChange={(e) => setBookStatus(e.target.value as "ongoing" | "completed")}
                  >
                    <option value="ongoing">Đang tiến hành (ongoing)</option>
                    <option value="completed">Đã hoàn thành (completed)</option>
                  </select>
                </div>
                <div className="pub-group">
                  <label htmlFor="tags">Tags (cách nhau bằng dấu phẩy)</label>
                  <input
                    id="tags"
                    type="text"
                    className="pub-input"
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder="Ví dụ: Tiên hiệp, Đô thị, Trọng sinh"
                  />
                </div>
              </div>

              <div className="pub-group">
                <label htmlFor="cover-upload">
                  Ảnh bìa (JPG hoặc PNG, tối đa 5MB)
                  {mode === "update" && <span style={{ textTransform: "none", fontWeight: "normal", color: "var(--text-secondary)" }}> (Để trống nếu giữ nguyên ảnh bìa cũ)</span>}
                </label>
                <label className="pub-file-label" htmlFor="cover-upload">
                  {coverFile ? `Đã chọn: ${coverFile.name}` : "Nhấn để chọn tập tin ảnh bìa..."}
                  <input
                    id="cover-upload"
                    type="file"
                    className="pub-file-input"
                    accept="image/png, image/jpeg"
                    onChange={(e) => setCoverFile(e.target.files?.[0] || null)}
                  />
                </label>
              </div>

              <h3 className="pub-section-title">Nội dung chương</h3>

              {chapters.map((chapter, index) => (
                <div key={index} className="pub-chapter-item">
                  <div className="pub-chapter-header">
                    <h4>Chương số {chapter.number}</h4>
                    {(mode !== "update" || editingChapterNumber === "new") && chapters.length > 1 && (
                      <button type="button" className="pub-remove-btn" onClick={() => handleRemoveChapter(index)}>
                        Bỏ chương này
                      </button>
                    )}
                  </div>

                  <div className="pub-form" style={{ gap: "16px" }}>
                    <div className="pub-row">
                      <div className="pub-group" style={{ gridColumn: "1 / 3" }}>
                        <label htmlFor={`chapter-title-${index}`}>Tiêu đề chương</label>
                        <input
                          id={`chapter-title-${index}`}
                          type="text"
                          className="pub-input"
                          value={chapter.title}
                          onChange={(e) => handleChapterFieldChange(index, "title", e.target.value)}
                          placeholder="Ví dụ: Tiết tử / Chương 1: Khởi đầu..."
                        />
                      </div>
                    </div>

                    <div className="pub-group">
                      <label htmlFor={`chapter-content-${index}`}>Nội dung chương (Tách đoạn tự động bằng dòng trống)</label>
                      <textarea
                        id={`chapter-content-${index}`}
                        className="pub-textarea"
                        style={{ minHeight: "220px" }}
                        value={chapter.content}
                        onChange={(e) => handleChapterFieldChange(index, "content", e.target.value)}
                        placeholder="Dán nội dung chương truyện vào đây..."
                        required
                      />
                    </div>
                  </div>
                </div>
              ))}

              <button
                type="button"
                className="pub-add-chapter-btn"
                onClick={handleAddChapter}
              >
                + Thêm chương tiếp theo
              </button>

              <div className="pub-actions">
                <button
                  type="submit"
                  className="pub-submit-btn"
                  disabled={isLoading}
                >
                  {isLoading ? "Đang xử lý..." : "Xuất bản ngay"}
                </button>
              </div>


            </>
          )}
        </form>
      </div>

      {chapterDeleteTarget && (
        <div className="publisher-dialog-backdrop" role="presentation">
          <section className="publisher-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-chapter-dialog-title">
            <span className="publisher-dialog-icon"><UiIcon name="trash" /></span>
            <h2 id="delete-chapter-dialog-title">Xóa chương?</h2>
            <p>Bạn sắp xóa <strong>Chương {chapterDeleteTarget.number}{chapterDeleteTarget.title ? `: ${chapterDeleteTarget.title}` : ""}</strong>. Các chương phía sau sẽ được đánh lại số liên tục; tiêu đề và nội dung của chúng được giữ nguyên.</p>
            <div className="publisher-dialog-actions">
              <button type="button" className="publisher-cancel-button" disabled={isLoading} onClick={() => { setChapterDeleteTarget(null); pendingChapterDeleteRef.current = null; }}>Hủy</button>
              <button type="button" className="publisher-confirm-delete" disabled={isLoading} onClick={() => void handleDeleteChapter()}>Xóa chương</button>
            </div>
          </section>
        </div>
      )}
      {isLoading && (
        <div className="pub-loading-overlay">
          <div className="pub-spinner" />
          <p>Đang ghi dữ liệu và đồng bộ lên máy chủ...</p>
        </div>
      )}
    </div>
  );
};
