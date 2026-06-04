# 그리드랩

빗썸과 Kraken 공개 API를 이용해 BTC, ETH, XRP 그리드 전략을 검증하는 Next.js 가상매매 앱입니다. 실제 주문은 전송하지 않습니다.

## 실행

```powershell
npm.cmd run dev
```

브라우저에서 `http://localhost:3000`으로 접속합니다.

## 주요 기능

- 빗썸 원화마켓과 Kraken USD마켓 탭 전환
- BTC, ETH, XRP 종목 지원
- TradingView Lightweight Charts 캔들 차트와 거래량
- 1분, 10분, 30분, 1시간, 일봉 전환
- WebSocket 실제 체결을 최근 500개의 1초 OHLC로 묶은 틱 차트
- Kraken 10분봉은 공식 5분봉 두 개를 앱에서 합산
- 빗썸·Kraken WebSocket 실시간 현재가와 마지막 캔들 갱신
- WebSocket 연결 종료 시 자동 재연결
- 차트에서 두 지점을 선택해 가격 차이, 등락률, 경과 시간 측정
- 최근 추세·ATR·변동성 기반 추천 그리드 범위와 밀도 계산
- 새 캔들 형성 시 가상 그리드 자동 재조정 옵션
- 그리드 범위, 개수, 운용 금액, 손절 한도 설정
- 가상 체결, 평가자산, 실현손익, 주문과 거래 기록 표시

## 빌드

```powershell
npm.cmd run build
npm.cmd run start
```

## 보안 원칙

- API 비밀키를 클라이언트 코드나 Git 저장소에 넣지 않습니다.
- 실제 주문용 Private API는 별도 서버 API에서만 호출해야 합니다.
- 충분한 백테스트와 소액 검증 전까지 주문 권한을 활성화하지 않습니다.
- 자동매매 앱에서는 출금 권한을 사용하지 않습니다.
