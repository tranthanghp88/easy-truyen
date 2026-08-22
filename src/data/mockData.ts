import type {Book,Chapter} from "../types/models";

export const books:Book[]=[
 {id:"rain",slug:"mua-qua-mien-ky-uc",title:"Mưa qua miền ký ức",author:"An Nhiên",description:"Có những cơn mưa đi qua chỉ để lại mùi đất ẩm. Cũng có những cơn mưa khiến người ta nhớ lại cả một thời tuổi trẻ — những điều đã nói, và cả những điều mãi mãi chưa kịp nói.",cover:"typographic",status:"ongoing",totalChapters:2240,tags:["Tiểu thuyết","Tình cảm"],updatedAt:"2026-08-18T08:00:00Z",hasAudio:true,color:"coral"},
 {id:"stars",slug:"nguoi-giu-nhung-vi-sao",title:"Người giữ những vì sao",author:"Hà Lam",description:"Một hành trình dài qua những thành phố và bầu trời không tên.",cover:"typographic",status:"ongoing",totalChapters:864,tags:["Truyện dài"],updatedAt:"2026-08-17T09:00:00Z",hasAudio:true,color:"blue"},
 {id:"porch",slug:"duoi-hien-nha-cu",title:"Dưới hiên nhà cũ",author:"Lê Minh",description:"Những ký ức nhỏ bé trong căn nhà đã đi qua nhiều mùa.",cover:"typographic",status:"completed",totalChapters:176,tags:["Gia đình"],updatedAt:"2026-07-02T09:00:00Z",hasAudio:false,color:"sand"},
 {id:"city",slug:"thanh-pho-khong-ngu",title:"Thành phố không ngủ",author:"Vũ Hạ",description:"Các số phận tình cờ gặp nhau giữa một thành phố luôn sáng đèn.",cover:"typographic",status:"ongoing",totalChapters:2048,tags:["Đô thị"],updatedAt:"2026-08-18T06:00:00Z",hasAudio:true,color:"ink"},
 {id:"river",slug:"dong-song-phia-bac",title:"Dòng sông phía Bắc",author:"Nguyên Khang",description:"Một dòng sông, ba thế hệ và những mùa lũ trở về.",cover:"typographic",status:"completed",totalChapters:76,tags:["Văn học"],updatedAt:"2026-06-12T06:00:00Z",hasAudio:false,color:"forest"},
 {id:"winter",slug:"thu-gui-mua-dong",title:"Thư gửi mùa đông",author:"Mai Chi",description:"Những lá thư chưa gửi nối hai người ở hai đầu mùa đông.",cover:"typographic",status:"ongoing",totalChapters:310,tags:["Lãng mạn"],updatedAt:"2026-08-18T04:00:00Z",hasAudio:true,color:"clay"},
];

const paragraphPool=[
 "Mưa bắt đầu rơi vào lúc thành phố vừa lên đèn. Từng hạt nhỏ nghiêng qua ô cửa, chạm vào khoảng im lặng giữa hai người như thể đã biết câu chuyện này từ rất lâu.",
 "Lam đặt tách trà xuống. Hơi ấm còn vương trên đầu ngón tay, nhưng căn phòng bỗng trở nên lạnh hơn sau câu nói ấy. Cô nhìn ra ngoài phố, nơi những mái hiên đang nối nhau thành một dải sáng nhòe trong mưa.",
 "“Có những chuyện,” cô nói chậm rãi, “nếu để quá lâu, người ta sẽ không còn biết phải bắt đầu từ đâu nữa.”",
 "Minh không trả lời. Anh vẫn ngồi đó, hai tay đan vào nhau, ánh mắt dừng ở chiếc đồng hồ cũ trên tường. Mười hai năm trước, cũng trong một buổi tối mưa như thế, anh đã chọn im lặng.",
 "Chúng ta thường nhớ nhất không phải điều đã xảy ra, mà là điều lẽ ra mình có thể làm khác đi.",
 "Ngoài kia, tiếng bánh xe lướt qua mặt đường ướt nghe như một lời thì thầm kéo dài. Lam khẽ mỉm cười. Đó không phải nụ cười của người đã quên, mà là của người cuối cùng cũng thôi chờ đợi.",
 "Cơn mưa vẫn còn rơi, nhưng lần đầu tiên sau rất nhiều năm, cả hai đều biết mình đã có thể bước tiếp.",
];
const chapterTitles=["Người trở về","Ngày nắng rất xanh","Bên kia con dốc","Khoảng sân đầy nắng","Những điều chưa kịp nói","Chuyến tàu về muộn","Một lời hẹn cũ","Mùa gió trở lại","Cơn mưa đầu mùa","Bức thư không gửi","Buổi chiều bên sông","Ngôi nhà có ánh đèn","Một ngày rất xa","Những con đường cũ","Giữa hai mùa nhớ","Phía sau ô cửa","Thành phố lên đèn","Ngày chúng ta gặp lại","Khoảng lặng","Sau ngày mưa tạnh"];
export const chapters:Chapter[]=chapterTitles.map((title,index)=>({id:`rain-${index+1}`,bookId:"rain",number:index+1,slug:`chuong-${index+1}`,title,content:Array.from({length:3},(_,round)=>paragraphPool[(index+round)%paragraphPool.length]).flatMap((first,round)=>[first,...paragraphPool.slice(0,round===2?4:3)]),audio:{duration:1122+index*7}}));
export const chaptersByBook:Record<string,Chapter[]>={rain:chapters,...Object.fromEntries(books.slice(1).map(book=>[book.id,Array.from({length:Math.min(book.totalChapters,120)},(_,i)=>({id:`${book.id}-${i+1}`,bookId:book.id,number:i+1,slug:`chuong-${i+1}`,title:`Chương ${i+1}`,content:paragraphPool.slice(0,4),audio:book.hasAudio?{duration:960+i*15}:undefined}))]))};
