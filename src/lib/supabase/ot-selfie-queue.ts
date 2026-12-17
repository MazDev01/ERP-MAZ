"use client";

/*
 * คิวเซลฟี่โอทีตอนออฟไลน์ (รอบที่ 376)
 *
 * ไม่มีเน็ตตอนถึงคิวถ่าย → เก็บภาพ+พิกัด+เวลาอุปกรณ์ไว้ใน IndexedDB
 * แล้วอัปขึ้นเมื่อมีเน็ต (flushSelfieQueue). เก็บเป็น Blob จริง
 * localStorage เก็บ Blob ไม่ได้ จึงใช้ IndexedDB.
 *
 * เวลาเซิร์ฟเวอร์ยังเป็นหลัก — takenAt ที่เก็บคือเวลาอุปกรณ์ตอนถ่าย
 * ใช้ส่งเป็น p_client_taken_at ให้ผู้อนุมัติดูประกอบ (รูปติดธงเสมอ)
 */

export type QueuedShot = {
  promptId: string;
  otId: string;
  otNo: string;
  seq: number;
  /** เวลาที่อุปกรณ์บอกว่าถ่าย (ISO) */
  takenAt: string;
  blob: Blob;
  geo: { lat: number; lng: number; acc: number } | null;
  device: "mobile" | "desktop";
};

const DB_NAME = "erp-maz-ot";
const STORE = "selfieQueue";

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "promptId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

function tx<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  return new Promise(async (resolve) => {
    const db = await openDb();
    if (!db) return resolve(null);
    try {
      const t = db.transaction(STORE, mode);
      const req = run(t.objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => resolve(null);
      t.oncomplete = () => db.close();
    } catch {
      resolve(null);
    }
  });
}

/** เก็บรูปออฟไลน์ไว้รออัป — คีย์ด้วย promptId (ซ้ำคิวเดิมทับของเก่า) */
export async function enqueueShot(item: QueuedShot): Promise<boolean> {
  const r = await tx("readwrite", (s) => s.put(item));
  return r !== null;
}

/** รายการที่รออัปทั้งหมด */
export async function listQueued(): Promise<QueuedShot[]> {
  const r = await tx<QueuedShot[]>("readonly", (s) => s.getAll() as IDBRequest<QueuedShot[]>);
  return r ?? [];
}

/** จำนวนที่รออัป */
export async function queuedCount(): Promise<number> {
  const r = await tx<number>("readonly", (s) => s.count());
  return r ?? 0;
}

/** เอาออกจากคิวเมื่ออัปสำเร็จ (หรือพ้นสภาพแล้ว) */
export async function removeQueued(promptId: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(promptId));
}
