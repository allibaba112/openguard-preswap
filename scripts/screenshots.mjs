// Takes README screenshots with headless Chrome. Needs the dev server running
// (npm run dev) and Chrome installed. CHROME_PATH overrides the browser path.
import puppeteer from "puppeteer-core";
const base = process.env.BASE_URL || "http://localhost:8787";
const shots = [
  ["01-home.png", "/", null],
  ["02-green-jup-live.png", "/?mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", ".result:not([hidden])"],
  ["03-amber-pyusd-live.png", "/?mint=2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", ".result:not([hidden])"],
  ["04-red-new-token-sample.png", "/?mint=14qAxqzXKKR7ykd7vdU8sLydotnrePgyttpPSJYsxd4R&sample=1", ".result:not([hidden])"],
];
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
for (const [file, path, sel] of shots) {
  await page.goto(base + path, { waitUntil: "networkidle0" });
  if (sel) await page.waitForSelector(sel, { timeout: 30000 });
  if (file.startsWith("03")) await page.evaluate(() => { document.querySelector("details.more").open = true; });
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: `docs/${file}`, fullPage: true });
  console.log("saved docs/" + file);
  await new Promise((r) => setTimeout(r, 4000)); // be gentle with the keyless rate limit
}
await browser.close();
