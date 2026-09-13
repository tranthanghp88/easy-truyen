import { useEffect, useState } from "react";
import type { Book } from "../types/models";

export function BookCover({ book, className = "dense-book-cover" }: { book: Book; className?: string }) {
  const [imageFailed, setImageFailed] = useState(false);
  const hasImage = /^https?:\/\//i.test(book.cover) && !imageFailed;

  useEffect(() => setImageFailed(false), [book.cover]);

  return (
    <div className={`${className} cover ${book.color}`}>
      {hasImage ? (
        <img className="book-cover-image" src={book.cover} alt={`Bìa truyện ${book.title}`} onError={() => setImageFailed(true)} />
      ) : (
        <>
          <span>{book.author.toUpperCase()}</span>
          <strong>{book.title}</strong>
          <i>{book.tags[0]?.toUpperCase()}</i>
        </>
      )}
    </div>
  );
}
