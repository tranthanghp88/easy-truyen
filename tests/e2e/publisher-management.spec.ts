import { test, expect } from "@playwright/test";
const user={id:"73000000-0000-4000-8000-000000000001",email:"admin@example.test",app_metadata:{role:"admin"},user_metadata:{display_name:"Admin"}};
const token=`eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({sub:user.id,role:"authenticated",exp:2080000000})).toString("base64url")}.signature`;
const books=[
 {id:"book-alpha",slug:"alpha-story",title:"Alpha Story",author:"An",description:"",cover:"typographic",status:"ongoing",totalChapters:1,tags:[],updatedAt:"2026-09-13T00:00:00Z",hasAudio:false,color:"coral"},
 {id:"book-beta",slug:"beta-hidden",title:"Truyện Beta",author:"Bình",description:"",cover:"typographic",status:"ongoing",totalChapters:1,tags:[],updatedAt:"2026-09-13T00:00:00Z",hasAudio:false,color:"coral"}
];
test.beforeEach(async({page})=>{
 await page.addInitScript(({token})=>{window.__MOCK_SUPABASE_URL__="https://mock.supabase.co";window.__MOCK_SUPABASE_KEY__=token;window.__PUBLISHER_API_URL__="http://127.0.0.1:3005/api/publisher/publish";},{token});
 await page.route("**/auth/v1/user*",r=>r.fulfill({json:user}));await page.route("**/auth/v1/token*",r=>r.fulfill({json:{access_token:token,refresh_token:"fake",token_type:"bearer",expires_in:3600,user}}));
 await page.route("**/rest/v1/**",r=>r.fulfill({json:[]}));await page.route("**/config.json",r=>r.fulfill({json:{novelDataBaseUrl:"https://data.test"}}));
 await page.route("https://data.test/index.json",r=>r.fulfill({json:{schemaVersion:"1.0.0",books}}));
 await page.route(/https:\/\/data\.test\/beta-hidden\/manifest\.json.*/,r=>r.fulfill({json:{schemaVersion:"1.0.0",book:books[1],catalogChunkSize:500,contentChunkSize:50,revision:4}}));
 await page.route("https://data.test/beta-hidden/catalog/1.json",r=>r.fulfill({json:{schemaVersion:"1.0.0",chunkNumber:1,chapters:[{id:"beta-ch-1",bookId:"book-beta",number:1,slug:"chuong-1",title:"Chapter 1"}]}}));
 await page.route("https://data.test/beta-hidden/chapters/1.json",r=>r.fulfill({json:{schemaVersion:"1.0.0",chunkNumber:1,chapters:{"1":["content"]}}}));
 await page.goto("/dang-nhap");await page.fill("#email",user.email);await page.fill("#password","test-only");await page.click('button[type="submit"]');await page.goto("/dang-truyen");
});
test("publisher management separates list, manual form, file import, edit and delete",async({page})=>{
 test.setTimeout(60000);
 await expect(page.getByRole("heading",{name:"Quản lý truyện"})).toBeVisible();
 await expect(page.getByRole("button",{name:"Đăng truyện mới"})).toBeVisible();
 await page.getByRole("button",{name:"Nhập truyện từ file"}).click();
 await expect(page.getByRole("heading",{name:"Nhập truyện từ file",exact:true})).toBeVisible();
 await expect(page.getByLabel("Nhập truyện từ a01")).toBeVisible();
 await page.getByRole("button",{name:"← Quản lý truyện"}).click();
 await page.getByLabel("Tìm truyện").fill("binh");
 const list=page.getByLabel("Danh sách truyện đã đăng");await expect(list.locator("article")).toHaveCount(1);await expect(list).toContainText("Truyện Beta");
 await page.getByRole("button",{name:"Sửa Truyện Beta"}).click();
 await expect(page.getByRole("heading",{name:"Sửa hoặc cập nhật truyện"})).toBeVisible();await expect(page.getByLabel("Tên truyện")).toHaveValue("Truyện Beta");
 await page.getByRole("button",{name:"← Quản lý truyện"}).click();
 await page.getByRole("button",{name:"Xóa Truyện Beta"}).click();const confirm=page.getByRole("button",{name:"Xóa vĩnh viễn"});await expect(confirm).toBeDisabled();
 await page.getByLabel("Nhập tên truyện để xác nhận").fill("Truyện Beta");await expect(confirm).toBeEnabled();
 await page.route("**/api/publisher/delete",async route=>{const body=route.request().postDataJSON();expect(body.bookId).toBe("book-beta");expect(body.expectedRevision).toBe(4);await route.fulfill({json:{result:{requestId:body.requestId,bookId:"book-beta",slug:"beta-hidden",revision:4,status:"deleted"}}});});
 await confirm.click();await expect(page.getByText("Đã xóa truyện “Truyện Beta”.")).toBeVisible();
});
