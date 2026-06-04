import "./globals.css";

export const metadata = {
  title: "그리드랩 | 빗썸 가상매매",
  description: "빗썸 공개 API 기반 가상 그리드 매매 연구소",
};

export default function RootLayout({ children }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
