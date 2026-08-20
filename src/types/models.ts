export type BookStatus = "ongoing" | "completed";
export type ReaderTheme = "light" | "warm" | "dark";

export interface AudioMetadata { src?: string; duration: number }
export interface Chapter { id:string; bookId:string; number:number; slug:string; title:string; content:string[]; audio?:AudioMetadata }
export interface Book { id:string; slug:string; title:string; author:string; description:string; cover:string; status:BookStatus; totalChapters:number; tags:string[]; updatedAt:string; hasAudio:boolean; color:string }
export interface ReadingProgress { bookId:string; chapterNumber:number; progressPercent:number; updatedAt:string }
export interface AudioProgress { bookId:string; chapterNumber:number; currentTime:number; duration:number; playbackRate:number; autoNext:boolean; updatedAt:string }
export interface ReaderSettings { theme:ReaderTheme; fontSize:number; width:number }
export interface NovelRepository { listBooks():Promise<Book[]>; getBook(slug:string):Promise<Book|undefined>; listChapters(bookId:string):Promise<Chapter[]>; getChapter(bookId:string,number:number):Promise<Chapter|undefined> }
