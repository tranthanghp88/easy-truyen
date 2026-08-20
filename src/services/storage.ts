import type {AudioProgress,ReaderSettings,ReadingProgress} from "../types/models";

const KEYS={reading:"novel-reader:reading-progress:v1",audio:"novel-reader:audio-progress:v1",settings:"novel-reader:reader-settings:v1"} as const;
const read=<T>(key:string,fallback:T):T=>{try{return JSON.parse(localStorage.getItem(key)??"") as T}catch{return fallback}};
const write=<T>(key:string,value:T)=>localStorage.setItem(key,JSON.stringify(value));
export const progressStorage={
 keys:KEYS,
 getReading(bookId:string){return read<Record<string,ReadingProgress>>(KEYS.reading,{})[bookId]},
 saveReading(value:ReadingProgress){const all=read<Record<string,ReadingProgress>>(KEYS.reading,{});all[value.bookId]=value;write(KEYS.reading,all);window.dispatchEvent(new Event("novel-progress"))},
 getAllReading(){return read<Record<string,ReadingProgress>>(KEYS.reading,{})},
 getAudio(bookId:string){return read<Record<string,AudioProgress>>(KEYS.audio,{})[bookId]},
 saveAudio(value:AudioProgress){const all=read<Record<string,AudioProgress>>(KEYS.audio,{});all[value.bookId]=value;write(KEYS.audio,all);window.dispatchEvent(new Event("novel-progress"))},
 getSettings(){return read<ReaderSettings>(KEYS.settings,{theme:"light",fontSize:19,width:730})},
 saveSettings(value:ReaderSettings){write(KEYS.settings,value)},
};
