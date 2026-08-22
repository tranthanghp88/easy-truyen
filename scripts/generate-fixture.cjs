const fs = require("fs");
const path = require("path");

const PUBLIC_NOVELS_DIR = path.join(__dirname, "..", "public", "novels");

const demoBooks = [
  {
    id: "rain",
    slug: "mua-qua-mien-ky-uc",
    title: "Mưa qua miền ký ức",
    author: "An Nhiên",
    description: "Có những cơn mưa đi qua chỉ để lại mùi đất ẩm. Cũng có những cơn mưa khiến người ta nhớ lại cả một thời tuổi trẻ — những điều đã nói, và cả những điều mãi mãi chưa kịp nói.",
    cover: "typographic",
    status: "ongoing",
    totalChapters: 5,
    tags: ["Tiểu thuyết", "Tình cảm"],
    updatedAt: "2026-08-18T08:00:00Z",
    hasAudio: true,
    color: "coral"
  },
  {
    id: "stars",
    slug: "nguoi-giu-nhung-vi-sao",
    title: "Người giữ những vì sao",
    author: "Hà Lam",
    description: "Một hành trình dài qua những thành phố và bầu trời không tên.",
    cover: "typographic",
    status: "ongoing",
    totalChapters: 5,
    tags: ["Truyện dài"],
    updatedAt: "2026-08-17T09:00:00Z",
    hasAudio: true,
    color: "blue"
  },
  {
    id: "porch",
    slug: "duoi-hien-nha-cu",
    title: "Dưới hiên nhà cũ",
    author: "Lê Minh",
    description: "Những ký ức nhỏ bé trong căn nhà đã đi qua nhiều mùa.",
    cover: "typographic",
    status: "completed",
    totalChapters: 5,
    tags: ["Gia đình"],
    updatedAt: "2026-07-02T09:00:00Z",
    hasAudio: false,
    color: "sand"
  },
  {
    id: "city",
    slug: "thanh-pho-khong-ngu",
    title: "Thành phố không ngủ",
    author: "Vũ Hạ",
    description: "Các số phận tình cờ gặp nhau giữa một thành phố luôn sáng đèn.",
    cover: "typographic",
    status: "ongoing",
    totalChapters: 5,
    tags: ["Đô thị"],
    updatedAt: "2026-08-18T06:00:00Z",
    hasAudio: true,
    color: "ink"
  },
  {
    id: "river",
    slug: "dong-song-phia-bac",
    title: "Dòng sông phía Bắc",
    author: "Nguyên Khang",
    description: "Một dòng sông, ba thế hệ và những mùa lũ trở về.",
    cover: "typographic",
    status: "completed",
    totalChapters: 5,
    tags: ["Văn học"],
    updatedAt: "2026-06-12T06:00:00Z",
    hasAudio: false,
    color: "forest"
  },
  {
    id: "winter",
    slug: "thu-gui-mua-dong",
    title: "Thư gửi mùa đông",
    author: "Mai Chi",
    description: "Những lá thư chưa gửi nối hai người ở hai đầu mùa đông.",
    cover: "typographic",
    status: "ongoing",
    totalChapters: 5,
    tags: ["Lãng mạn"],
    updatedAt: "2026-08-18T04:00:00Z",
    hasAudio: true,
    color: "clay"
  }
];

const stressBook = {
  id: "stress-5000",
  slug: "sieu-pham-5000-chuong",
  title: "Siêu phẩm 5000 chương",
  author: "Vô Danh",
  description: "Bộ truyện giả lập phục vụ công tác kiểm thử tải dữ liệu lớn lên tới 5000 chương của hệ thống Reader.",
  cover: "typographic",
  status: "ongoing",
  totalChapters: 5000,
  tags: ["Kiểm thử", "Hệ thống"],
  updatedAt: "2026-08-21T12:00:00Z",
  hasAudio: true,
  color: "coral"
};

const paragraphPool = [
  "Mưa bắt đầu rơi vào lúc thành phố vừa lên đèn. Từng hạt nhỏ nghiêng qua ô cửa, chạm vào khoảng im lặng giữa hai người như thể đã biết câu chuyện này từ rất lâu.",
  "Lam đặt tách trà xuống. Hơi ấm còn vương trên đầu ngón tay, nhưng căn phòng bỗng trở nên lạnh hơn sau câu nói ấy. Cô nhìn ra ngoài phố, nơi những mái hiên đang nối nhau thành một dải sáng nhòe trong mưa.",
  "“Có những chuyện,” cô nói chậm rãi, “nếu để quá lâu, người ta sẽ không còn biết phải bắt đầu từ đâu nữa.”",
  "Minh không trả lời. Anh vẫn ngồi đó, hai tay đan vào nhau, ánh mắt dừng ở chiếc đồng hồ cũ trên tường. Mười hai năm trước, cũng trong một buổi tối mưa như thế, anh đã chọn im lặng.",
  "Chúng ta thường nhớ nhất không phải điều đã xảy ra, mà là điều lẽ ra mình có thể làm khác đi.",
  "Ngoài kia, tiếng bánh xe lướt qua mặt đường ướt nghe như một lời thì thầm kéo dài. Lam khẽ mỉm cười. Đó không phải nụ cười của người đã quên, mà là của người cuối cùng cũng thôi chờ đợi.",
  "Cơn mưa vẫn còn rơi, nhưng lần đầu tiên sau rất nhiều năm, cả hai đều biết mình đã có thể bước tiếp."
];

const chapterTitles = [
  "Người trở về", "Ngày nắng rất xanh", "Bên kia con dốc", "Khoảng sân đầy nắng",
  "Những điều chưa kịp nói", "Chuyến tàu về muộn", "Một lời hẹn cũ", "Mùa gió trở lại",
  "Cơn mưa đầu mùa", "Bức thư không gửi", "Buổi chiều bên sông", "Ngôi nhà có ánh đèn",
  "Một ngày rất xa", "Những con đường cũ", "Giữa hai mùa nhớ", "Phía sau ô cửa",
  "Thành phố lên đèn", "Ngày chúng ta gặp lại", "Khoảng lặng", "Sau ngày mưa tạnh"
];

function ensureDirectoryExists(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function generate() {
  const includeStress = process.argv.includes("--stress") || process.argv.includes("stress");
  console.log(`Generating JSON packages (Stress Book: ${includeStress})...`);

  ensureDirectoryExists(PUBLIC_NOVELS_DIR);

  const booksToGen = [...demoBooks];
  if (includeStress) {
    booksToGen.push(stressBook);
  }

  // 1. Library Manifest (index.json)
  const libraryManifest = {
    schemaVersion: "1.0.0",
    books: booksToGen
  };
  fs.writeFileSync(
    path.join(PUBLIC_NOVELS_DIR, "index.json"),
    JSON.stringify(libraryManifest, null, 2)
  );
  console.log("Written index.json");

  // 2. Build details for each book
  for (const book of booksToGen) {
    const bookDir = path.join(PUBLIC_NOVELS_DIR, book.slug);
    const catalogDir = path.join(bookDir, "catalog");
    const chaptersDir = path.join(bookDir, "chapters");

    ensureDirectoryExists(bookDir);
    ensureDirectoryExists(catalogDir);
    ensureDirectoryExists(chaptersDir);

    // Book Manifest (manifest.json)
    const bookManifest = {
      schemaVersion: "1.0.0",
      book,
      catalogChunkSize: 500,
      contentChunkSize: 50
    };
    fs.writeFileSync(
      path.join(bookDir, "manifest.json"),
      JSON.stringify(bookManifest, null, 2)
    );

    // Generate Chapters metadata & contents chunks
    const totalChapters = book.totalChapters;
    const catalogChunkSize = 500;
    const contentChunkSize = 50;

    const catalogChunksCount = Math.ceil(totalChapters / catalogChunkSize);
    const contentChunksCount = Math.ceil(totalChapters / contentChunkSize);

    // Write catalog chunks
    for (let c = 1; c <= catalogChunksCount; c++) {
      const startNum = (c - 1) * catalogChunkSize + 1;
      const endNum = Math.min(totalChapters, c * catalogChunkSize);
      const chunkChapters = [];

      for (let num = startNum; num <= endNum; num++) {
        const titleIdx = (num - 1) % chapterTitles.length;
        const title = num <= chapterTitles.length ? chapterTitles[titleIdx] : `Chương ${num}`;
        chunkChapters.push({
          id: `${book.id}-${num}`,
          bookId: book.id,
          number: num,
          slug: `chuong-${num}`,
          title: title,
          audio: book.hasAudio ? { duration: 960 + num * 15 } : undefined
        });
      }

      const catalogChunk = {
        schemaVersion: "1.0.0",
        chunkNumber: c,
        chapters: chunkChapters
      };

      fs.writeFileSync(
        path.join(catalogDir, `${c}.json`),
        JSON.stringify(catalogChunk)
      );
    }

    // Write content chunks
    for (let c = 1; c <= contentChunksCount; c++) {
      const startNum = (c - 1) * contentChunkSize + 1;
      const endNum = Math.min(totalChapters, c * contentChunkSize);
      const chunkChaptersContent = {};

      for (let num = startNum; num <= endNum; num++) {
        const paragraphs = [
          `Đây là nội dung của chương thứ ${num} của truyện ${book.title}.`,
          ...paragraphPool.slice(0, 3)
        ];
        chunkChaptersContent[String(num)] = paragraphs;
      }

      const contentChunk = {
        schemaVersion: "1.0.0",
        chunkNumber: c,
        chapters: chunkChaptersContent
      };

      fs.writeFileSync(
        path.join(chaptersDir, `${c}.json`),
        JSON.stringify(contentChunk)
      );
    }
    console.log(`Generated ${book.slug} (${totalChapters} chapters)`);
  }

  console.log("Fixture generation completed successfully!");
}

generate();
