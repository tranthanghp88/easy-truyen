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
test("publisher hides JSON import, searches books, and requires exact-title delete confirmation",async({page})=>{
 await expect(page.getByLabel("Nhập truyện từ a01")).toHaveCount(0);
 await page.getByRole("button",{name:"Cập nhật truyện hiện có"}).click();
 await page.getByLabel("Tìm truyện").fill("binh");
 await expect(page.locator("#book-select option")).toHaveCount(2);
 await page.locator("#book-select").selectOption("book-beta");await expect(page.getByLabel("Tên truyện")).toHaveValue("Truyện Beta");
 await page.getByRole("button",{name:"Xóa truyện này"}).click();const confirm=page.getByRole("button",{name:"Xác nhận xóa truyện"});await expect(confirm).toBeDisabled();
 await page.getByLabel("Tên truyện xác nhận").fill("Truyện Beta");await expect(confirm).toBeEnabled();
 await page.route("**/api/publisher/delete",async route=>{const body=route.request().postDataJSON();expect(body.bookId).toBe("book-beta");expect(body.expectedRevision).toBe(4);await route.fulfill({json:{result:{requestId:body.requestId,bookId:"book-beta",slug:"beta-hidden",revision:4,status:"deleted"}}});});
 await confirm.click();await expect(page.getByText("Đã xóa truyện “Truyện Beta”.")).toBeVisible();
});
