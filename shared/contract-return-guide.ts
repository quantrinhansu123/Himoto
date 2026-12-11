export function contractReturnGuide(company?: boolean, early?: boolean, late?: boolean) {
  return [
    'Ảnh hợp đồng và tình trạng xe 4 góc + 1 video, rõ biển số, chìa khóa và mũ bảo hiểm.',
    'Hoàn bằng chuyển khoản: lưu ảnh QR kèm số tài khoản ngân hàng của khách, đối chiếu người nhận trước khi chuyển.',
    ...(late ? [
      'Tính quá hạn đến giờ khách thực tế bàn giao xe cho công ty. Nếu không bố trí được người đến lấy, hướng dẫn khách mang xe đến cơ sở.',
      company ? 'Hợp đồng thu vào TK công ty: nếu thu quá hạn bằng CK cá nhân thì lưu bill, nếu thu tiền mặt thì chụp tổng tiền khách trả.'
        : 'Hợp đồng thu vào TK cá nhân / tiền mặt: không yêu cầu thông tin bổ sung riêng cho quá hạn.',
    ] : []),
    ...(early ? [company ? 'Trả trước hạn, hợp đồng đã thu vào TK công ty: lấy số tài khoản của khách để đối chiếu khoản hoàn.'
      : 'Trả trước hạn, hợp đồng đã thu vào TK cá nhân / tiền mặt: không yêu cầu thêm thông tin ngoài hồ sơ trả xe.'] : []),
    'Ghi riêng phí quá hạn và sửa chữa, thu các khoản còn thiếu rồi mới hoàn cọc.',
  ];
}
