/*
 * เสียงเตือนสั้น ๆ สำหรับ "ถึงเวลาถ่ายเซลฟี่โอที" ตอนหน้าเปิดอยู่ (รอบที่ 365)
 *
 * แจ้งเตือนแบบ push มีเสียงของระบบปฏิบัติการอยู่แล้ว (silent=false + vibrate)
 * แต่ถ้าผู้ใช้เปิดแอปค้างอยู่ เบราว์เซอร์มักกลืนแจ้งเตือน/เสียงนั้นไป คิวสุ่มเลย
 * โผล่มาเงียบ ๆ — ช่วงถ่ายมีแค่ 10 นาที ถ้าไม่สะดุดก็พลาดได้ง่าย
 *
 * สร้างเสียง chime สองโน้ตด้วย Web Audio (ไม่ต้องโหลดไฟล์เสียง) + สั่นเครื่อง
 * นโยบาย autoplay: ปลดล็อก AudioContext ตอนผู้ใช้แตะจอ/กดคีย์ครั้งแรก
 */

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!ctx) {
    try {
      ctx = new AC();
    } catch {
      return null;
    }
  }
  return ctx;
}

/* ปลดล็อกเสียงด้วยการโต้ตอบครั้งแรกของผู้ใช้ (ครั้งเดียวพอ) */
if (typeof window !== "undefined") {
  const unlock = () => void getCtx()?.resume().catch(() => {});
  window.addEventListener("pointerdown", unlock, { once: true });
  window.addEventListener("keydown", unlock, { once: true });
}

/** เล่นเสียงเตือนถ่ายเซลฟี่ (chime สองโน้ต) + สั่นเครื่องถ้ารองรับ */
export function playSelfieAlert(): void {
  try {
    navigator.vibrate?.([140, 70, 140]);
  } catch {
    /* บางเบราว์เซอร์ไม่มี vibrate — ข้ามไป */
  }

  const c = getCtx();
  if (!c) return;
  void c.resume().catch(() => {});

  const now = c.currentTime;
  const gate = c.createGain();
  gate.gain.value = 0.9;
  gate.connect(c.destination);

  /* โน้ตขึ้นสองตัวให้รู้สึก "เรียกให้ทำ" ไม่ใช่เสียงเตือนทั่วไป */
  const notes: Array<[number, number]> = [
    [880, 0],      // A5
    [1318.5, 0.16], // E6
  ];
  for (const [freq, at] of notes) {
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const t0 = now + at;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.3, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
    osc.connect(g);
    g.connect(gate);
    osc.start(t0);
    osc.stop(t0 + 0.2);
  }
}
