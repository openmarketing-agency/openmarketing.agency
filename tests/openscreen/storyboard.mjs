// Storyboard for vendor/capture.mjs: schedule a post in the demo app. Four beats, about 12 s.
export const url = process.env.DEMO_URL ?? "http://127.0.0.1:8765/index.html";
export const viewport = { width: 1280, height: 720 };
export const scale = Number(process.env.CAPTURE_SCALE ?? 2);

export async function prepare(page) {
	await page.waitForSelector("#schedule-1");
	await page.mouse.move(640, 600);
	await page.waitForTimeout(500);
}

export async function run(s) {
	await s.wait(1800); // beat 1: the drafts list
	await s.moveTo("#schedule-1", 900); // beat 2: open the scheduler
	await s.click();
	await s.wait(1200);
	await s.moveTo("#when", 800); // beat 3: pick a time
	await s.click();
	await s.type("Tue 9:00", 70);
	await s.wait(600);
	await s.moveTo("#confirm", 800); // beat 4: confirm, toast and status change
	await s.click();
	await s.wait(1800);
	await s.move(1230, 690, 800); // park the pointer off every label
	await s.wait(1200);
}
