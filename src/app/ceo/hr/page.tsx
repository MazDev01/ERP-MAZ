import { CeoHrActs } from "@/components/ceo-hr-acts";
import { CeoView } from "@/components/ceo-view";
import { HrDashboardPage } from "@/components/hr-dashboard-page";

export const metadata = { title: "บุคคล — ERP MAZ" };

/* ต้นแบบ ceo-hr.html — แดชบอร์ดฝ่ายบุคคลแบบดูอย่างเดียว ซ่อนปุ่มจัดการเงินเดือน · ปุ่มอนุมัติลาฝึกงานยังอยู่ตามต้นแบบ
   ท้ายหน้าเป็นรายการที่ผู้บริหารทำแทนฝ่ายบุคคล (#30) */
export default function Page() {
  return (
    <CeoView>
      <HrDashboardPage />
      <CeoHrActs />
    </CeoView>
  );
}
