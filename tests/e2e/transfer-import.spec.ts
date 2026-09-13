import { test, expect } from "@playwright/test";
import { checksum, transferManifest, type TransferPackage } from "../../supabase/functions/_shared/transfer";
const user={id:"70000000-0000-4000-8000-000000000090",email:"publisher@example.test",app_metadata:{role:"admin"},user_metadata:{display_name:"Publisher"}};
const token=`eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify({sub:user.id,role:"authenticated",exp:2080000000})).toString("base64url")}.signature`;
async function fixture(number = 1) {
 const content=["Synthetic local test only"];
 const pkg: TransferPackage={schemaVersion:"a01-a05/1",source:{application:"a01",bookId:"source-ui-test",revision:"1",exportedAt:"2026-09-11T00:00:00Z",kind:"real"},book:{id:"source-ui-test",slug:"source-ui-test",title:"Synthetic UI",author:"Test",description:"",status:"ongoing",tags:[]},chapters:[{id:`source-ui-chapter-${number}`,number,title:`Chapter ${number}`,content,checksum:await checksum(content)}],manifestChecksum:""};
 pkg.manifestChecksum=await checksum(transferManifest(pkg));return pkg;
}
test.beforeEach(async({page})=>{
 await page.addInitScript(({token})=>{window.__MOCK_SUPABASE_URL__="https://mock.supabase.co";window.__MOCK_SUPABASE_KEY__=token;window.__PUBLISHER_API_URL__="http://127.0.0.1:3005/api/publisher/publish";},{token});
 await page.route("**/auth/v1/user*",route=>route.fulfill({json:user}));
 await page.route("**/auth/v1/token*",route=>route.fulfill({json:{access_token:token,refresh_token:"fake",token_type:"bearer",expires_in:3600,user}}));
 await page.route("**/rest/v1/**",route=>route.fulfill({json:[]}));
 await page.route("**/index.json",route=>route.fulfill({json:{schemaVersion:"1.0.0",books:[]}}));
 await page.goto("/dang-nhap");await page.fill("#email",user.email);await page.fill("#password","local-test-only");await page.click('button[type="submit"]');await expect(page).toHaveURL("/");await page.goto("/dang-truyen");
});
test("timeout after commit + reload resumes one request without duplicate",async({page})=>{
 let commits=0;const ids=new Set<string>();let committed:any;
 await page.route("**/api/publisher/transfer",async route=>{
  const body=route.request().postDataJSON();ids.add(body.requestId);
  if(body.action==="begin") return route.fulfill({json:{result:{received:[],result:committed||null}}});
  if(body.action==="chapter") return route.fulfill({json:{result:{received:[1],result:null}}});
  commits++;committed={publishId:body.requestId,bookId:"source-ui-test",slug:"source-ui-test",revision:1,status:"applied"};await route.abort("failed");
 });
 await page.getByLabel("Gói truyện a01").setInputFiles({name:"test.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(await fixture()))});
 await expect(page.getByText("1–1",{exact:true})).toBeVisible();
 await expect(page.getByText("Tạo truyện mới",{exact:true})).toBeVisible();
 await expect(page.getByText("0",{exact:true})).toHaveCount(2);
 const button=page.getByRole("button",{name:"Xuất bản truyện đã chọn"});await expect(button).toBeEnabled();await button.evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click(); });
 await expect(page.getByRole("status")).toContainText("Kết nối gián đoạn");await page.reload();
 await page.getByRole("button",{name:"Tiếp tục / Thử lại"}).click();await expect(page.getByRole("status")).toContainText("Xuất bản thành công");
 expect(commits).toBe(1);expect(ids.size).toBe(1);
});
test("invalid package performs no hosted mutation",async({page})=>{
 let writes=0;await page.route("**/api/publisher/transfer",route=>{writes++;return route.fulfill({json:{}});});
 const pkg=await fixture();pkg.chapters[0].content=["tampered"];
 await page.getByLabel("Gói truyện a01").setInputFiles({name:"test.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(pkg))});
 await expect(page.getByRole("status")).toContainText("checksum");expect(writes).toBe(0);
});
test("conflict is never reported as success",async({page})=>{
 await page.route("**/api/publisher/transfer",route=>{const body=route.request().postDataJSON();return route.fulfill({json:{result:body.action==="begin"?{received:[],result:null}:body.action==="chapter"?{received:[1],result:null}:{publishId:body.requestId,bookId:"source-ui-test",slug:"source-ui-test",revision:2,status:"conflict"}}});});
 await page.getByLabel("Gói truyện a01").setInputFiles({name:"test.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(await fixture()))});await page.getByRole("button",{name:"Xuất bản truyện đã chọn"}).click();
 await expect(page.getByRole("status")).toContainText("không ghi đè");await expect(page.getByRole("button",{name:"Đóng yêu cầu xung đột và chọn lại"})).toBeVisible();
});

test("new novel package cannot begin at chapter 2001",async({page})=>{
 let writes=0;await page.route("**/api/publisher/transfer",route=>{writes++;return route.fulfill({json:{}});});
 await page.getByLabel("Gói truyện a01").setInputFiles({name:"test.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(await fixture(2001)))});
 await expect(page.getByRole("status")).toContainText("phải bắt đầu từ chương 1");
 expect(writes).toBe(0);
});
