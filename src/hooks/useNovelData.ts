import {useEffect,useState} from "react";
import {novelRepository} from "../data/repository";
import type {Book,Chapter} from "../types/models";

export function useBooks(){const[data,setData]=useState<Book[]>([]);useEffect(()=>{void novelRepository.listBooks().then(setData)},[]);return data}
export function useBook(slug?:string){const[book,setBook]=useState<Book>();useEffect(()=>{if(slug)void novelRepository.getBook(slug).then(setBook)},[slug]);return book}
export function useChapters(bookId?:string){const[data,setData]=useState<Chapter[]>([]);useEffect(()=>{if(bookId)void novelRepository.listChapters(bookId).then(setData)},[bookId]);return data}
