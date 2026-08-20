import type {NovelRepository} from "../types/models";
import {books,chaptersByBook} from "./mockData";

export const novelRepository:NovelRepository={
 async listBooks(){return books},
 async getBook(slug){return books.find(book=>book.slug===slug)},
 async listChapters(bookId){return chaptersByBook[bookId]??[]},
 async getChapter(bookId,number){return chaptersByBook[bookId]?.find(chapter=>chapter.number===number)},
};
