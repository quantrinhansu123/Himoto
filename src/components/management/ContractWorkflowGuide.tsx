import { contractReturnGuide } from '../../../shared/contract-return-guide';

export type ContractWorkflow='rental'|'reservation'|'handover'|'renewal'|'return'|'battery_swap';
export function ContractWorkflowGuide({workflow,company,early,late}:{workflow:ContractWorkflow;company?:boolean;early?:boolean;late?:boolean}) {
  const items=workflow==='reservation'?['Ghi loại xe cần thuê và số ngày thuê.','Tiền giữ xe: chuyển khoản vào tài khoản cá nhân, tối thiểu một ngày tiền thuê; lưu ảnh biên nhận.','Nếu khách không đến như lịch hẹn: tiền giữ xe không hoàn lại, ghi nhận doanh thu cho cơ sở.']
    :workflow==='renewal'?['Bắt buộc lưu ảnh bill chuyển khoản hoặc tiền mặt trước khi hoàn thành gia hạn đã thu tiền. Chỉ ghi khoản đã nhận; ngày hẹn trả mới và phí gia hạn phải khớp thỏa thuận.']
    :workflow==='return'?contractReturnGuide(company,early,late)
    :workflow==='battery_swap'?['Ảnh biển số xe, ảnh phần trăm pin lúc nhận và video pin cửa hàng đã đổi cho khách.','Đối chiếu pin giao / nhận. Pin xe dưới 20% phát sinh phí 100.000 đ mỗi lượt; chỉ ghi phiếu thu khi đã thực nhận.']
    :['Hợp đồng đủ thông tin, chữ ký, không tẩy xóa.','Biên nhận thanh toán: CK công ty ghi họ tên khách + mã hợp đồng + ngày ký; CK cá nhân ghi họ tên khách; tiền mặt chụp tổng số tiền khách trả.','Ảnh xe 4 góc + 1 video; ảnh bàn giao khách nhận xe rõ biển số, chìa khóa và mũ bảo hiểm.','Ảnh 3 trang CCCD điện tử + GPLX trên VNeID. Nếu chưa có: CCCD bản cứng 2 mặt / hộ chiếu + GPLX 2 mặt.','Thẻ sinh viên / vé máy bay khứ hồi nếu áp dụng giảm giá.','Thông tin bổ sung tùy khách: ảnh danh bạ theo đầu số 03 / 09 / 08; đơn giao hàng Shopee / TikTok để đối chiếu địa chỉ nhà hiện tại; trang mạng xã hội và thông tin khác nếu cần.'];
  return <details className="mg-workflow-guide"><summary>{workflow==='return'?'Hồ sơ cần kiểm tra khi trả xe':workflow==='reservation'?'Quy trình đặt cọc giữ xe':workflow==='renewal'?'Hồ sơ gia hạn':workflow==='battery_swap'?'Quy trình đổi pin':'Danh mục hồ sơ theo từng trường hợp'}</summary><ul>{items.map(item=><li key={item}>{item}</li>)}</ul></details>;
}
