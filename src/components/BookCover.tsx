import type {Book} from "../types/models";
export function BookCover({book,className="dense-book-cover"}:{book:Book;className?:string}){return <div className={`${className} cover ${book.color}`}><span>{book.author.toUpperCase()}</span><strong>{book.title}</strong><i>{book.tags[0]?.toUpperCase()}</i></div>}
