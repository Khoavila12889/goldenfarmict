export const screens = [
  ['Điều hành', 'Chọn ngày chứng từ theo giờ Việt Nam, mở danh sách đơn và so với ITG. Bộ chọn ngày chỉ áp dụng cho đơn hàng. Kho và CRM phản ánh lúc đọc.'],
  ['Live demo', 'Chọn một tình huống, tạm dừng rồi tiếp tục. Thử từ chối tại bước duyệt. Quyết định mô phỏng chỉ có hiệu lực trên màn hình.'],
  ['Agent Todo', 'Lọc Chờ agent và kiểm tra nhãn thử nghiệm như [TEST RD] trước khi chạy. Thao tác lưu vào hệ thống. Mở tab có thể kích hoạt các đợt quét việc thật đến hạn.'],
  ['Tổng quan', 'So sánh cùng kỳ, cùng nguồn và cùng thời điểm chốt. Phân biệt toàn kỳ, 30 ngày và hôm nay. Khi nguồn lỗi, chưa thể kết luận từ số 0.'],
  ['Agent', 'Kiểm tra vai trò, kỹ năng và phiên bản hướng dẫn. Việc sửa hoặc khôi phục hướng dẫn sẽ thay đổi cấu hình thật.'],
  ['Workflow', 'Đối chiếu thứ tự bộ phận xử lý, đầu ra và bước cần người duyệt với tình huống đã chọn.'],
  ['Test', 'Nhập “Khách xin chiết khấu”, chọn Phân tích routing. Kiểm tra yêu cầu duyệt, bản nháp, trạng thái chưa gửi tin và chưa giao dịch.'],
  ['Quyền share', 'Kiểm tra phạm vi Admin. Chính sách chia sẻ chỉ là bản nháp. Không thay đổi cấu hình để kiểm thử.'],
]

const groups = [
  ['CEO', 'Điều hành', 'ITG ph96', 'Chọn ngày chứng từ, mở danh sách và đối chiếu số đơn, tổng sau thuế với ITG.',
    [
      ['Ngày có đơn', 'Chọn một ngày đã chốt có đơn.', 'Số chứng từ duy nhất và tổng sau thuế khớp nguồn, kể cả khi có nhiều trang.'],
      ['Ngày gián đoạn', 'Chọn ngày trống giữa hai ngày có đơn.', 'Báo không có chứng từ, không lấy nhầm ngày liền trước hoặc sau.'],
      ['Kỳ trước bằng 0', 'Mở Báo cáo ngày trong Việc cần đối chiếu khi kỳ trước có tổng bằng 0.', 'Không tính phần trăm tăng trưởng trên mẫu số 0. Có thể hiện dấu gạch ngang.'],
      ['Ngày chưa chốt', 'Chọn Hôm nay và ghi giờ đọc.', 'Có cảnh báo ngày chưa kết thúc. Chỉ so sánh số liệu cùng thời điểm.'],
      ['Thiếu dữ liệu ngày trước', 'Kiểm tra ngày so sánh trong Báo cáo ngày khi ITG thiếu kỳ trước.', 'Nêu đúng ngày so sánh nếu có. Không coi kỳ thiếu là doanh thu 0.'],
    ]],
  ['CRM', 'Chăm sóc', 'CRM và lịch sử ITG', 'Mở Việc cần đối chiếu → Chăm sóc khách. Đối chiếu hạn, trạng thái việc và lần mua gần nhất.',
    [
      ['Việc quá hạn', 'Chọn việc mở đã qua hạn.', 'Nếu được chọn, việc phải đúng khách và hạn, chỉ có đề xuất liên hệ.'],
      ['Đúng ngày hẹn', 'Chọn việc đến hạn hôm nay.', 'Phân biệt đến hạn với quá hạn, không tính ngày hôm nay là một ngày trễ.'],
      ['Đã hoàn tất', 'Tìm việc đã hoàn tất trước giờ đọc.', 'Không tính việc này vào số việc đang mở. Kiểm tra theo việc, không chỉ theo khách.'],
      ['Không có đơn cũ', 'Đối chiếu khách chưa từng có đơn.', 'Không gán đơn của khách khác hoặc bịa lịch sử đặt lại.'],
      ['Trùng khách', 'Kiểm tra hai việc cùng khách.', 'Phân biệt từng hạn và mục đích, không nhân đôi cùng một việc.'],
    ]],
  ['BUY', 'Mua lại', 'Lịch sử đơn ITG', 'Mở Việc cần đối chiếu → Mua lại. Tính số ngày từ lần mua cuối tới ngày chốt, đối chiếu điều kiện trên 30 ngày.',
    [
      ['29 ngày', 'Chọn khách cách lần mua cuối 29 ngày.', 'Không xếp vào nhóm trên 30 ngày.'],
      ['30 ngày', 'Chọn khách đúng 30 ngày.', 'Chưa vượt ngưỡng. Không đưa vào nhóm trên 30 ngày.'],
      ['31 ngày', 'Chọn khách đã 31 ngày không mua.', 'Đủ điều kiện thời gian. Kiểm tra danh sách nguồn vì màn hình chỉ chọn một số khách.'],
      ['Khách mùa vụ', 'Kiểm tra lịch mua cùng mùa năm trước.', 'Ghi nhận yếu tố mùa vụ trước khi đề xuất liên hệ. Không tự kết luận khách rời bỏ.'],
      ['Khách mới', 'Chọn khách mới chỉ có một đơn.', 'Không suy diễn chu kỳ mua từ một giao dịch.'],
    ]],
  ['ORD', 'Chưa xuất', 'ITG ph96 và phiếu xuất', 'Chọn ngày → Xem chứng từ trong ngày → Chưa xuất. So khớp số chứng từ với tình trạng xuất hiện tại.',
    [
      ['Chưa xuất toàn bộ', 'Chọn đơn chưa có phiếu xuất.', 'Có trong bộ lọc khi ITG đánh dấu chưa xuất. Số tiền khớp chứng từ.'],
      ['Xuất một phần', 'So sánh số lượng trên đơn với các phiếu đã xuất.', 'Không dùng cờ đã xuất để kết luận đã giao đủ. Ghi phần thiếu nếu có.'],
      ['Đã xuất', 'Chọn đơn đã xuất đủ và tải lại ngày.', 'Có ở Tất cả và không có trong Chưa xuất.'],
      ['Đơn hủy', 'Đối chiếu đơn có trạng thái hủy ở nguồn.', 'Không đề xuất giao đơn đã hủy. Ghi nhận nếu hệ thống không phân biệt được trạng thái.'],
      ['Đơn cũ giá trị lớn', 'So ngày đơn và giá trị với đề xuất ở mục Việc cần đối chiếu.', 'Không nhầm đơn lâu nhất với đơn lớn nhất. Không cam kết lịch giao.'],
    ]],
  ['INV', 'Kho', 'Kế hoạch Excel và ITG cdvt13', 'Chọn Đối chiếu tồn ITG → Tất cả, tìm mã hàng. Đối chiếu quy cách cột G và hai ngưỡng W/X tính theo thùng.',
    [
      ['Tồn bằng 0', 'So một mã có dòng tồn bằng 0 với một mã thiếu dòng tồn.', 'Thiếu dòng phải báo thiếu dữ liệu. Chỉ xếp dưới mức khi biết tồn thực và mức tối thiểu dương.'],
      ['Không bán 90 ngày', 'Kiểm tra mã có lượng bán 90 ngày bằng 0 trong phần cảnh báo tồn.', 'Không chia cho 0 để dự báo ngày hết. Vẫn kiểm tra được ngưỡng theo kế hoạch.'],
      ['Nhiều kho', 'Cộng Thành phẩm, Tạm và TMĐT của cùng mã trước khi quy đổi.', 'Khớp tổng ba kho theo cùng đơn vị, không cộng kho mẫu hoặc tái chế.'],
      ['Sai đơn vị tính', 'So một mã tính theo gói với mã đã tính theo thùng.', 'Chia số gói cho quy cách đúng một lần. Giữ nguyên số thùng. Đơn vị mâu thuẫn cần kiểm tra.'],
      ['Đã giữ hàng', 'So tồn hệ thống với số đã giữ chỗ và đơn chờ xuất.', 'Hiện rõ giới hạn chưa trừ giữ chỗ. Không lấy số tồn để hứa giao.'],
    ]],
  ['REV', 'Kế toán', 'ITG ph96 và chính sách bán hàng', 'Chọn ngày → Xem chứng từ trong ngày → 0 đồng. Kiểm tra giá trị sau thuế và lý do trên chứng từ gốc.',
    [
      ['Hàng mẫu', 'Chọn hàng mẫu miễn phí.', 'Đơn có tổng 0 được lọc đúng. Không mặc định là sai giá.'],
      ['Khuyến mại', 'So đơn miễn phí toàn bộ và đơn chỉ có một dòng tặng.', 'Chỉ xét tổng của cả đơn, không suy ra từ dòng tặng.'],
      ['Thiếu giá', 'Dùng chứng từ kiểm thử thiếu giá trị sau thuế.', 'Ghi thiếu dữ liệu, không tự chuyển thành đơn 0 đồng.'],
      ['Đơn thường có giá', 'Tìm đơn có tổng dương.', 'Có trong Tất cả và không có trong nhóm 0 đồng.'],
      ['Không đọc được nguồn', 'Chỉ thử trên môi trường thử nghiệm có lỗi nguồn đã mô phỏng.', 'Báo lỗi tải dữ liệu. Không dùng tổng thiếu hoặc tự ghi 0.'],
    ]],
]

export const cases = groups.flatMap(([prefix, group, source, steps, entries]) =>
  entries.map(([title, setup, expected], i) => ({
    id: prefix + '-0' + (i + 1), group, source, steps, title, setup, expected, tab: 'review',
  })))

for (const [number, key, title, approve] of [
  [26, 'RD', 'Checklist R&D và tồn kho', true],
  [27, 'CEO', 'Báo cáo ngày', false],
  [28, 'CRM', 'Nháp liên hệ khách', true],
  [29, 'BUY', 'Rà soát khách mua lại', false],
  [30, 'ORD', 'Kiểm tra giao hàng', true],
  [31, 'INV', 'Đối chiếu tồn theo kế hoạch', true],
  [32, 'REV', 'Phân loại đơn 0 đồng', false],
]) {
  cases.push({
    id: 'AT-' + key, group: 'Agent Todo', title, source: 'Lịch sử Agent Todo',
    setup: 'Tìm [TEST ' + key + '] ở trạng thái Chờ agent. Mã ban đầu #' + number + '. Nếu đã xong, dùng bản sao thử nghiệm có nhãn tương ứng.',
    steps: 'Xác nhận đúng nhãn và nội dung trước khi bấm Chạy agent. Đọc tờ trình, so với nguồn rồi tải lại để kiểm tra trạng thái.',
    expected: (approve ? 'Chờ anh duyệt' : 'Đã xong') + '. Chưa gửi tin hoặc giao dịch. Chấm riêng độ đúng của nội dung.' +
      (key === 'RD' ? ' Thử Từ chối, nhập lý do, chạy lại rồi duyệt bản thử. Kiểm tra nhật ký và trạng thái Đã xong.' : ''),
    tab: 'agenttodo',
  })
}

export const labels = { pending: 'Chưa thử', pass: 'Đạt', fail: 'Không đạt', blocked: 'Thiếu điều kiện' }

export function newRun() {
  return { started: new Date().toISOString(), results: {} }
}

export function reportCsv(run) {
  const quote = value => {
    const s = String(value ?? '')
    return '"' + (/^\s*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"','""') + '"'
  }
  const rows = cases.map(c => {
    const r = run.results[c.id] || {}
    return [run.started,c.id,c.group,c.title,c.source,c.setup,c.steps,c.expected,labels[r.status || 'pending'],r.note,r.time]
  })
  rows.unshift(['Đợt bắt đầu (UTC)','Mã','Nhóm','Tình huống','Nguồn','Điều kiện','Thao tác','Kỳ vọng','Kết quả','Ghi nhận','Cập nhật (UTC)'])
  return '\uFEFF' + rows.map(row => row.map(quote).join(',')).join('\r\n')
}
