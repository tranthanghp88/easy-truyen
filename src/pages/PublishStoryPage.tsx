import React, { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import { deleteBook, publishBook, PublisherClientError } from "../services/publisherClient";
import { convertTextToParagraphs } from "../publishing/contracts";
import { novelRepository } from "../data/repository";
import type { PublishBookCommand, PublishBookResult } from "../publishing/contracts";
import type { Book } from "../types/models";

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
      color: string;
    };
  }>;
}

interface PendingPublish {
  fingerprint: string;
  command: PublishBookCommand;
}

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
  const [booksList, setBooksList] = useState<Book[]>([]);
  const [selectedBookId, setSelectedBookId] = useState<string>("");
  const [bookSearch, setBookSearch] = useState("");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");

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
  const [editingChapterNumber, setEditingChapterNumber] = useState<number | "new">("new");

  const [expectedRevision, setExpectedRevision] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [publishedResult, setPublishedResult] = useState<PublishBookResult | null>(null);

  const isAdmin = user?.app_metadata?.role === "admin";
  const createBookIdRef = useRef(globalThis.crypto.randomUUID());
  const pendingPublishRef = useRef<PendingPublish | null>(null);
  const pendingDeleteRef = useRef<{ bookId: string; revision: number; requestId: string } | null>(null);
  const filteredBooks = useMemo(() => {
    const query = bookSearch.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi");
    if (!query) return booksList;
    return booksList.filter((book) => `${book.title} ${book.author} ${book.slug}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi").includes(query));
  }, [bookSearch, booksList]);

  // Load books list for update mode
  useEffect(() => {
    if (status === "authenticated" && isAdmin) {
      novelRepository.listBooks()
        .then((books) => {
          setBooksList(books);
        })
        .catch(() => {
          setErrorMsg("Không thể tải danh sách truyện hiện có từ máy chủ.");
        });
    }
  }, [status, isAdmin]);

  // Handle selected book change in update mode
  const handleBookSelect = async (bookId: string) => {
    setSelectedBookId(bookId);
    setErrorMsg(null);
    setSuccessMsg(null);
    setPublishedResult(null);
    setShowDeleteConfirm(false);
    setDeleteConfirmText("");
    pendingDeleteRef.current = null;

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
      setEditingChapterNumber("new");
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

      const chapterPage = await novelRepository.listChapters(bookId, { offset: 0, limit: Math.max(1, manifest.book.totalChapters || 1) });
      const numbers = chapterPage.items.map((chapter) => chapter.number).sort((a, b) => a - b);
      setExistingChapterNumbers(numbers);
      const firstNumber = numbers[0];
      if (firstNumber) {
        const existingChapter = await novelRepository.getChapter(bookId, firstNumber);
        if (existingChapter) {
          setEditingChapterNumber(firstNumber);
          setChapters([{ number: firstNumber, title: existingChapter.title, content: existingChapter.content.join("\n\n") }]);
        }
      } else {
        const nextNum = (manifest.book.totalChapters || 0) + 1;
        setEditingChapterNumber("new");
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

  return (
    <div className="pub-container">
      <div className="pub-card">
        <button type="button" className="ghost-button" onClick={() => navigate(-1)} style={{ marginBottom: "20px" }}>
          ← Trở lại
        </button>
        <h1 className="pub-title">Trình xuất bản truyện</h1>
        <p className="pub-subtitle">Đăng truyện mới hoặc cập nhật chương truyện trực tiếp lên hệ thống.</p>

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

        <div className="pub-tabs">
          <button
            type="button"
            className={`pub-tab ${mode === "create" ? "active" : ""}`}
            onClick={() => {
              setMode("create");
              handleBookSelect("");
            }}
          >
            Đăng truyện mới
          </button>
          <button
            type="button"
            className={`pub-tab ${mode === "update" ? "active" : ""}`}
            onClick={() => {
              setMode("update");
              handleBookSelect("");
            }}
          >
            Cập nhật truyện hiện có
          </button>
        </div>

        <form onSubmit={handleSubmit} className="pub-form">
          {mode === "update" && (
            <div className="pub-group">
              <label htmlFor="book-search">Tìm truyện</label>
              <input id="book-search" type="search" className="pub-input" value={bookSearch} onChange={(e) => setBookSearch(e.target.value)} placeholder="Tìm theo tên truyện, tác giả hoặc slug…" />
              <small>{filteredBooks.length} / {booksList.length} truyện</small>
              <label htmlFor="book-select">Chọn truyện cần cập nhật</label>
              <select
                id="book-select"
                className="pub-select"
                value={selectedBookId}
                onChange={(e) => handleBookSelect(e.target.value)}
              >
                <option value="">-- Chọn truyện từ thư viện --</option>
                {filteredBooks.map((book) => (
                  <option key={book.id} value={book.id}>
                    {book.title} (Phiên bản: {book.slug})
                  </option>
                ))}
              </select>
            </div>
          )}

          {mode === "update" && selectedBookId && existingChapterNumbers.length > 0 && (
            <div className="pub-group">
              <label htmlFor="chapter-edit-select">Chọn chương cần sửa</label>
              <select
                id="chapter-edit-select"
                className="pub-select"
                value={editingChapterNumber}
                onChange={(e) => void handleExistingChapterSelect(e.target.value)}
              >
                {existingChapterNumbers.map((number) => <option key={number} value={number}>Chương {number}</option>)}
                <option value="new">＋ Thêm chương mới</option>
              </select>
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
                    {chapters.length > 1 && (
                      <button
                        type="button"
                        className="pub-remove-btn"
                        onClick={() => handleRemoveChapter(index)}
                      >
                        Xóa chương này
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

              {mode === "update" && selectedBookId && (
                <section className="pub-danger-zone" aria-label="Xóa truyện">
                  <h3>Xóa truyện</h3>
                  {!showDeleteConfirm ? (
                    <button type="button" className="pub-danger-button" onClick={() => setShowDeleteConfirm(true)}>Xóa truyện này</button>
                  ) : (
                    <>
                      <p>Thao tác này xóa truyện và toàn bộ chương khỏi website. Nhập chính xác tên truyện <strong>{selectedBookForUpdate?.title}</strong> để xác nhận.</p>
                      <label htmlFor="delete-confirm-title">Tên truyện xác nhận</label>
                      <input id="delete-confirm-title" className="pub-input" value={deleteConfirmText} onChange={(e) => setDeleteConfirmText(e.target.value)} autoComplete="off" />
                      <div className="pub-actions">
                        <button type="button" className="ghost-button" onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText(""); }}>Hủy</button>
                        <button type="button" className="pub-danger-button" disabled={isLoading || deleteConfirmText !== selectedBookForUpdate?.title} onClick={() => void handleDeleteBook()}>Xác nhận xóa truyện</button>
                      </div>
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </form>
      </div>

      {isLoading && (
        <div className="pub-loading-overlay">
          <div className="pub-spinner" />
          <p>Đang ghi dữ liệu và đồng bộ lên máy chủ...</p>
        </div>
      )}
    </div>
  );
};
