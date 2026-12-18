import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata(
  'Chính sách quyền riêng tư',
  'Cách DokiTruyen xử lý dữ liệu tài khoản và dữ liệu đăng nhập Google.',
  '/quyen-rieng-tu',
);

export default function PrivacyPage() {
  return (
    <article className="glass-panel" style={{ maxWidth: 760, margin: '2rem auto', padding: '1.5rem', lineHeight: 1.7 }}>
      <h1>Chính sách quyền riêng tư</h1>
      <h2>Thông tin tài khoản</h2>
      <p>
        DokiTruyen lưu địa chỉ email và tên hiển thị để quản lý tài khoản. Khi bạn dùng tính năng theo dõi truyện
        hoặc lưu lịch sử đọc, thông tin đó được gắn với tài khoản để đồng bộ trên các thiết bị.
      </p>
      <h2>Đăng nhập bằng Google</h2>
      <p>
        Khi bạn chọn đăng nhập bằng Google, DokiTruyen nhận địa chỉ email, trạng thái xác minh email, tên hiển thị
        và mã định danh tài khoản Google. DokiTruyen dùng các thông tin này để xác minh danh tính, tạo hoặc liên kết
        tài khoản và duy trì quyền truy cập vào tài khoản đó. Tên, email và mã định danh được lưu trong cơ sở dữ liệu
        của DokiTruyen. Mã xác thực do Google gửi được kiểm tra khi bạn đăng nhập.
      </p>
      <p>
        Quyền truy cập của tính năng này giới hạn ở thông tin hồ sơ cơ bản. Trang web cũng có lựa chọn đăng nhập
        và đăng ký bằng email.
      </p>
      <h2>Quản lý dữ liệu</h2>
      <p>
        Bạn có thể thu hồi quyền đăng nhập của DokiTruyen trong phần kết nối ứng dụng bên thứ ba của Tài khoản Google.
        Để hỏi về dữ liệu đã lưu hoặc gửi yêu cầu xóa tài khoản, liên hệ địa chỉ hỗ trợ hiển thị trên màn hình đăng nhập Google của DokiTruyen.
      </p>
    </article>
  );
}
