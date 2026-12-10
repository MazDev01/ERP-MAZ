import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // เปิดผ่าน IP เครือข่ายได้ (HMR ไม่ถูกบล็อก) ตอน dev
  allowedDevOrigins: ["26.224.66.120"],

  /*
   * ป้ายวงกลมดำของ Next ตอน dev อยู่มุมซ้ายล่าง ไปทับช่องแรกของแถบเมนูล่างบนมือถือพอดี
   * (เจ้าของแจ้ง 8 ต.ค. 2569 — เข้าใจว่าหน้าจอเพี้ยน) ปิดทิ้งไปเลย ข้อผิดพลาดยังเด้งเตือนตามปกติ
   * ของจริงที่ build แล้วไม่มีป้ายนี้อยู่แล้ว
   */
  devIndicators: false,

  /*
   * ไม่ประกาศว่าเว็บนี้สร้างด้วยอะไร (ตรวจระบบ 9 ธ.ค. 2569)
   *
   * Next ใส่ส่วนหัว X-Powered-By: Next.js ให้เองทุกคำขอ คนที่หาเว็บที่ติดช่องโหว่
   * ของเฟรมเวิร์กรุ่นใดรุ่นหนึ่งกวาดหาจากส่วนหัวนี้ ปิดไปไม่ได้ทำให้ปลอดภัยขึ้นเอง
   * แต่ตัดข้อมูลที่ให้เปล่าโดยไม่ได้อะไรกลับมาออกไป
   */
  poweredByHeader: false,

  /*
   * ลิงก์เก่าที่ไม่มีหน้าแล้ว — พาไปหน้าที่ใกล้เคียงแทนการขึ้น 404 (รอบที่ 297)
   *
   * /acc/credits เป็นหน้าใบลดหนี้/ใบเพิ่มหนี้ที่เจ้าของสั่งพักไว้ 24 ก.ย. 2569
   * (เอกสารพวกนี้ออกจากโปรแกรมบัญชีของฝ่ายบัญชีเอง ไม่ใช่จากระบบนี้)
   * โค้ดยังอยู่แต่ไม่มี route ใครเปิดลิงก์เก่าหรือที่คั่นหน้าไว้จึงเจอหน้าไม่พบ
   * ส่งไปหน้าวางบิลซึ่งเป็นงานที่ใกล้ที่สุดแทน
   */
  async redirects() {
    return [
      { source: "/acc/credits", destination: "/acc/billing", permanent: false },
      { source: "/acc/credits/:path*", destination: "/acc/billing", permanent: false },
    ];
  },

  async headers() {
    return [
      {
        /*
         * ส่วนหัวความปลอดภัยของทุกหน้า (ตรวจความปลอดภัย 5 ต.ค. 2569 · SEC-02)
         * เดิมไม่ส่งอะไรเลย เว็บอื่นจึงเอาหน้าเราไปซ้อนใน iframe หลอกให้กดได้ (clickjacking)
         *
         * CSP ย้ายไปออกที่ src/proxy.ts แล้ว (รอบที่ 274 · SEC-02)
         *      เพราะ nonce ต้องสร้างใหม่ทุกคำขอ ไฟล์นี้ออกได้แค่ค่าคงที่
         *      ถ้าเขียน CSP ไว้ทั้งสองที่ เบราว์เซอร์จะบังคับทั้งสองฉบับทับกัน
         *      แล้วอ่านยากว่าอะไรถูกบล็อกเพราะข้อไหน จึงเหลือที่เดียว
         * Permissions-Policy: เปิด geolocation ให้เว็บเราเองเท่านั้น (หน้าลงเวลาต้องใช้พิกัด)
         *      กล้องเปิดให้ด้วยเพราะถ่ายรูปแนบใบเบิกและรูปโปรไฟล์บนมือถือ
         * HSTS มีผลเฉพาะตอนเสิร์ฟผ่าน https ของจริง บน localhost เบราว์เซอร์จะข้ามให้เอง
         */
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "geolocation=(self), camera=(self), microphone=(), payment=(), usb=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
      {
        /* service worker ต้องไม่ถูกแคช ไม่งั้นตัวเก่าจะค้างอยู่หลัง deploy
           และต้องเสิร์ฟจากรากเว็บถึงจะคุมได้ทั้งไซต์ */
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
