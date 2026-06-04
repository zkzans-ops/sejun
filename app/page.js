"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CandlestickSeries, ColorType, HistogramSeries, LineStyle, createChart } from "lightweight-charts";

const EXCHANGES = {
  bithumb: { name: "빗썸", currency: "KRW", startingCash: 10_000_000, defaultMarket: "KRW-BTC" },
  kraken: { name: "Kraken", currency: "USD", startingCash: 10_000, defaultMarket: "XBTUSD" },
};
const MARKETS = {
  "KRW-BTC": { name: "비트코인", symbol: "BTC" },
  "KRW-ETH": { name: "이더리움", symbol: "ETH" },
  "KRW-XRP": { name: "엑스알피", symbol: "XRP" },
  "XBTUSD": { name: "비트코인", symbol: "BTC" },
  "ETHUSD": { name: "이더리움", symbol: "ETH" },
  "XRPUSD": { name: "엑스알피", symbol: "XRP" },
  "PF_XBTUSD": { name: "비트코인 무기한", symbol: "BTC" },
  "PF_ETHUSD": { name: "이더리움 무기한", symbol: "ETH" },
  "PF_XRPUSD": { name: "엑스알피 무기한", symbol: "XRP" },
};
const TIMEFRAMES = {
  "tick": { label: "틱" },
  "1m": { label: "1분", bithumb: "minutes/1", kraken: 1 },
  "10m": { label: "10분", bithumb: "minutes/10", kraken: 5, aggregate: 10 },
  "30m": { label: "30분", bithumb: "minutes/30", kraken: 30 },
  "1h": { label: "1시간", bithumb: "minutes/60", kraken: 60 },
  "1d": { label: "일봉", bithumb: "days", kraken: 1440 },
};
const KRAKEN_WS_SYMBOLS = { XBTUSD: "BTC/USD", ETHUSD: "ETH/USD", XRPUSD: "XRP/USD" };
const FUTURES_MARKETS = ["PF_XBTUSD", "PF_ETHUSD", "PF_XRPUSD"];
const FUTURES_RESOLUTIONS = { "1m": "1m", "10m": "5m", "30m": "30m", "1h": "1h", "1d": "1d" };

const money = (value, currency) => currency === "KRW"
  ? `${Math.round(value).toLocaleString("ko-KR")}원`
  : `$${Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const commaNumber = (value) => value === "" ? "" : Number(value).toLocaleString("ko-KR");
const numericValue = (value) => {
  const cleaned = value.replace(/[^\d.]/g, "");
  const [whole, ...decimals] = cleaned.split(".");
  return decimals.length ? `${whole}.${decimals.join("")}` : whole;
};
const koreanDate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "numeric", day: "numeric" });
const koreanDateTime = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const timestampToDate = (time) => new Date((typeof time === "number" ? time : Date.UTC(time.year, time.month - 1, time.day) / 1000) * 1000);
const quantityText = (value) => Number(value).toLocaleString("en-US", { maximumFractionDigits: 8 });
const sideText = (side) => side === "BUY" ? "매수" : "매도";
const actionText = (action) => ({ BUY: "매수", SELL: "매도", BLOCK: "차단", ALLOCATE: "초기 배분", ADJUST: "자동 조정" }[action] || action);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function analyzeMarket(candles, currentPrice) {
  if (candles.length < 50 || !currentPrice) return null;
  const recent = candles.slice(-50);
  const closes = recent.map((candle) => candle.trade_price);
  const trueRanges = recent.slice(1).map((candle, index) => Math.max(
    candle.high_price - candle.low_price,
    Math.abs(candle.high_price - closes[index]),
    Math.abs(candle.low_price - closes[index]),
  ));
  const atr = average(trueRanges.slice(-14));
  const shortAverage = average(closes.slice(-10));
  const longAverage = average(closes.slice(-30));
  const slope = (closes.at(-1) - closes.at(-11)) / 10;
  const changes = closes.slice(1).map((close, index) => Math.abs((close / closes[index]) - 1));
  const volatility = average(changes.slice(-20));
  const trendStrength = atr ? clamp(Math.abs(shortAverage - longAverage) / (atr * 2), 0, 1) : 0;
  const direction = shortAverage > longAverage ? 1 : shortAverage < longAverage ? -1 : 0;
  const predictedMove = clamp(slope * 5, -atr * 2, atr * 2);
  const center = currentPrice + predictedMove;
  const halfRange = Math.max(atr * (3.2 + volatility * 30), currentPrice * 0.025);
  const lowerBias = direction > 0 ? 0.85 : direction < 0 ? 1.15 : 1;
  const upperBias = direction > 0 ? 1.15 : direction < 0 ? 0.85 : 1;
  const lower = center - halfRange * lowerBias;
  const upper = center + halfRange * upperBias;
  const targetSpacing = Math.max(atr * 0.28, currentPrice * 0.002);
  const count = clamp(Math.round((upper - lower) / targetSpacing), 12, 60);
  const confidence = Math.round(clamp(45 + trendStrength * 35 - volatility * 250, 25, 85));
  return {
    lower,
    upper,
    count,
    center,
    atr,
    confidence,
    direction,
    label: direction > 0 ? "상승 우세" : direction < 0 ? "하락 우세" : "횡보 예상",
    reason: `ATR ${((atr / currentPrice) * 100).toFixed(2)}% · 단기/장기 평균과 최근 기울기 기반`,
    candleTime: candles.at(-1).candle_date_time_utc,
  };
}

function priceStep(price, currency) {
  if (currency === "USD") {
    if (price >= 1000) return 1;
    if (price >= 10) return 0.01;
    return 0.0001;
  }
  if (price >= 10_000_000) return 1000;
  if (price >= 1_000_000) return 100;
  if (price >= 10_000) return 10;
  return 1;
}

function initialAccount(exchange = "bithumb") {
  return { cash: EXCHANGES[exchange].startingCash, assetQuantity: 0, grid: null, trades: [], realizedProfit: 0 };
}

function aggregateCandles(candles, minutes) {
  const groups = new Map();
  candles.forEach((candle) => {
    const bucket = Math.floor(candle.timestamp / (minutes * 60 * 1000)) * minutes * 60 * 1000;
    const group = groups.get(bucket) || [];
    group.push(candle);
    groups.set(bucket, group);
  });
  return [...groups.entries()].map(([timestamp, group]) => ({
    timestamp,
    candle_date_time_utc: new Date(timestamp).toISOString(),
    opening_price: group[0].opening_price,
    high_price: Math.max(...group.map((item) => item.high_price)),
    low_price: Math.min(...group.map((item) => item.low_price)),
    trade_price: group.at(-1).trade_price,
    candle_acc_trade_volume: group.reduce((sum, item) => sum + item.candle_acc_trade_volume, 0),
  }));
}

async function fetchBithumbData(market, timeframe) {
  const [candleResponse, tickerResponse] = await Promise.all([
    fetch(`https://api.bithumb.com/v1/candles/${TIMEFRAMES[timeframe].bithumb}?market=${market}&count=200`),
    fetch(`https://api.bithumb.com/v1/ticker?markets=${market}`),
  ]);
  if (!candleResponse.ok || !tickerResponse.ok) throw new Error("빗썸 API 응답 오류");
  return { candles: (await candleResponse.json()).reverse(), ticker: (await tickerResponse.json())[0] };
}

async function fetchKrakenData(market, timeframe) {
  const interval = TIMEFRAMES[timeframe].kraken;
  const [ohlcResponse, tickerResponse] = await Promise.all([
    fetch(`https://api.kraken.com/0/public/OHLC?pair=${market}&interval=${interval}`),
    fetch(`https://api.kraken.com/0/public/Ticker?pair=${market}`),
  ]);
  if (!ohlcResponse.ok || !tickerResponse.ok) throw new Error("Kraken API 응답 오류");
  const ohlc = await ohlcResponse.json();
  const tickerPayload = await tickerResponse.json();
  if (ohlc.error?.length || tickerPayload.error?.length) throw new Error("Kraken API 데이터 오류");
  const pairKey = Object.keys(ohlc.result).find((key) => key !== "last");
  const tickerKey = Object.keys(tickerPayload.result)[0];
  let candles = ohlc.result[pairKey].map((item) => ({
    timestamp: Number(item[0]) * 1000,
    candle_date_time_utc: new Date(Number(item[0]) * 1000).toISOString(),
    opening_price: Number(item[1]),
    high_price: Number(item[2]),
    low_price: Number(item[3]),
    trade_price: Number(item[4]),
    candle_acc_trade_volume: Number(item[6]),
  }));
  if (TIMEFRAMES[timeframe].aggregate) candles = aggregateCandles(candles, TIMEFRAMES[timeframe].aggregate);
  const rawTicker = tickerPayload.result[tickerKey];
  const last = Number(rawTicker.c[0]);
  const open = Number(rawTicker.o);
  return { candles: candles.slice(-200), ticker: { trade_price: last, signed_change_rate: open ? (last / open) - 1 : 0 } };
}

async function fetchTickerOnly(exchange, market) {
  if (exchange === "bithumb") {
    const response = await fetch(`https://api.bithumb.com/v1/ticker?markets=${market}`);
    if (!response.ok) throw new Error("빗썸 API 응답 오류");
    return (await response.json())[0];
  }
  const response = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${market}`);
  if (!response.ok) throw new Error("Kraken API 응답 오류");
  const payload = await response.json();
  const rawTicker = payload.result[Object.keys(payload.result)[0]];
  const last = Number(rawTicker.c[0]);
  const open = Number(rawTicker.o);
  return { trade_price: last, signed_change_rate: open ? (last / open) - 1 : 0 };
}

async function fetchKrakenFuturesData(market, timeframe) {
  const tickerResponse = await fetch(`https://futures.kraken.com/derivatives/api/v3/tickers?symbol=${market}`);
  if (!tickerResponse.ok) throw new Error("Kraken Futures API 응답 오류");
  const tickerPayload = await tickerResponse.json();
  const rawTicker = tickerPayload.tickers?.find((item) => item.symbol === market);
  if (!rawTicker) throw new Error("Kraken Futures 종목 정보를 찾을 수 없습니다.");
  if (timeframe === "tick") {
    return { candles: [], ticker: { trade_price: Number(rawTicker.last), mark_price: Number(rawTicker.markPrice), funding_rate: Number(rawTicker.fundingRate), signed_change_rate: rawTicker.open24h ? (Number(rawTicker.last) / Number(rawTicker.open24h)) - 1 : 0 } };
  }
  const resolution = FUTURES_RESOLUTIONS[timeframe];
  const candleResponse = await fetch(`https://futures.kraken.com/api/charts/v1/trade/${market}/${resolution}?count=200`);
  if (!candleResponse.ok) throw new Error("Kraken Futures 캔들 응답 오류");
  const candlePayload = await candleResponse.json();
  let candles = candlePayload.candles.map((candle) => ({
    timestamp: Number(candle.time),
    candle_date_time_utc: new Date(Number(candle.time)).toISOString(),
    opening_price: Number(candle.open),
    high_price: Number(candle.high),
    low_price: Number(candle.low),
    trade_price: Number(candle.close),
    candle_acc_trade_volume: Number(candle.volume),
  }));
  if (timeframe === "10m") candles = aggregateCandles(candles, 10);
  return { candles: candles.slice(-200), ticker: { trade_price: Number(rawTicker.last), mark_price: Number(rawTicker.markPrice), funding_rate: Number(rawTicker.fundingRate), signed_change_rate: rawTicker.open24h ? (Number(rawTicker.last) / Number(rawTicker.open24h)) - 1 : 0 } };
}

export default function Home() {
  const [exchange, setExchange] = useState("bithumb");
  const [marketType, setMarketType] = useState("spot");
  const [market, setMarket] = useState("KRW-BTC");
  const [timeframe, setTimeframe] = useState("1h");
  const [candles, setCandles] = useState([]);
  const [ticker, setTicker] = useState(null);
  const [connection, setConnection] = useState("연결 중");
  const [liveStatus, setLiveStatus] = useState("실시간 연결 중");
  const [account, setAccount] = useState(() => initialAccount("bithumb"));
  const [activeTab, setActiveTab] = useState("orders");
  const [form, setForm] = useState({ lower: "", upper: "", count: 20, capital: 2_000_000, lossLimit: 8 });
  const [autoAdjust, setAutoAdjust] = useState(false);
  const [leverage, setLeverage] = useState(2);
  const [futuresMargin, setFuturesMargin] = useState(1000);
  const [futuresPosition, setFuturesPosition] = useState(null);
  const lastAutoAdjustRef = useRef(null);
  const accountGridRef = useRef(null);

  const currentPrice = ticker?.trade_price || 0;
  const marketInfo = MARKETS[market];
  const exchangeInfo = EXCHANGES[exchange];
  const marketOptions = exchange === "bithumb" ? ["KRW-BTC", "KRW-ETH", "KRW-XRP"] : marketType === "futures" ? FUTURES_MARKETS : ["XBTUSD", "ETHUSD", "XRPUSD"];
  const activeOrders = account.grid?.orders.filter((order) => order.status === "OPEN") || [];
  const equity = account.cash + account.assetQuantity * currentPrice;
  const futuresPnl = futuresPosition ? (futuresPosition.side === "LONG" ? currentPrice - futuresPosition.entryPrice : futuresPosition.entryPrice - currentPrice) * futuresPosition.size : 0;
  const futuresEquity = account.cash + (futuresPosition?.margin || 0) + futuresPnl;
  const completedTrades = account.trades.filter((trade) => !["BLOCK", "ALLOCATE"].includes(trade.action)).length;
  const forecast = useMemo(() => analyzeMarket(candles, currentPrice), [candles, currentPrice]);

  useEffect(() => {
    accountGridRef.current = account.grid;
  }, [account.grid]);

  const loadMarketData = useCallback(async () => {
    setConnection("시세 조회 중");
    try {
      const result = exchange === "kraken" && marketType === "futures"
        ? await fetchKrakenFuturesData(market, timeframe)
        : timeframe === "tick"
        ? { candles: [], ticker: await fetchTickerOnly(exchange, market) }
        : exchange === "bithumb"
          ? await fetchBithumbData(market, timeframe)
          : await fetchKrakenData(market, timeframe);
      const { candles: nextCandles, ticker: nextTicker } = result;
      setCandles(nextCandles);
      setTicker(nextTicker);
      setConnection(`연결됨 · ${new Date().toLocaleTimeString("ko-KR")}`);
      setForm((current) => {
        if (accountGridRef.current) return current;
        const step = priceStep(nextTicker.trade_price, exchangeInfo.currency);
        return {
          ...current,
          lower: Math.round((nextTicker.trade_price * 0.92) / step) * step,
          upper: Math.round((nextTicker.trade_price * 1.08) / step) * step,
        };
      });
    } catch (error) {
      setConnection(`연결 실패 · ${error.message}`);
    }
  }, [exchange, market, marketType, timeframe, exchangeInfo.currency]);

  useEffect(() => {
    loadMarketData();
  }, [loadMarketData]);

  useEffect(() => {
    let socket;
    let reconnectTimer;
    let closedByCleanup = false;

    const updateLivePrice = (price, changeRate) => {
      if (!Number.isFinite(price)) return;
      setTicker((current) => ({
        ...(current || {}),
        trade_price: price,
        signed_change_rate: Number.isFinite(changeRate) ? changeRate : current?.signed_change_rate || 0,
      }));
      setCandles((current) => {
        if (timeframe === "tick") return current;
        if (!current.length) return current;
        const next = [...current];
        const latest = { ...next.at(-1) };
        latest.trade_price = price;
        latest.high_price = Math.max(latest.high_price, price);
        latest.low_price = Math.min(latest.low_price, price);
        next[next.length - 1] = latest;
        return next;
      });
    };

    const appendTradeTick = (price, quantity, timestamp = Date.now()) => {
      if (timeframe !== "tick" || !Number.isFinite(price)) return;
      const bucket = Math.floor(timestamp / 1000) * 1000;
      setTicker((current) => ({ ...(current || {}), trade_price: price }));
      setCandles((current) => {
        const existingIndex = current.findIndex((candle) => candle.timestamp === bucket);
        if (existingIndex >= 0) {
          const next = [...current];
          const existing = next[existingIndex];
          next[existingIndex] = {
            ...existing,
            high_price: Math.max(existing.high_price, price),
            low_price: Math.min(existing.low_price, price),
            trade_price: price,
            candle_acc_trade_volume: existing.candle_acc_trade_volume + (Number(quantity) || 0),
          };
          return next;
        }
        return [...current, {
          timestamp: bucket,
          candle_date_time_utc: new Date(bucket).toISOString(),
          opening_price: price,
          high_price: price,
          low_price: price,
          trade_price: price,
          candle_acc_trade_volume: Number(quantity) || 0,
        }].sort((a, b) => a.timestamp - b.timestamp).slice(-500);
      });
    };

    const connect = () => {
      setLiveStatus("실시간 연결 중");
      if (exchange === "bithumb") {
        socket = new WebSocket("wss://pubwss.bithumb.com/pub/ws");
        socket.onopen = () => {
          socket.send(JSON.stringify({ type: "ticker", symbols: [market.replace("-", "_")], tickTypes: ["24H"] }));
          socket.send(JSON.stringify({ type: "transaction", symbols: [market.replace("-", "_")] }));
          setLiveStatus("실시간");
        };
        socket.onmessage = (event) => {
          const payload = JSON.parse(event.data);
          if (payload.type === "ticker" && payload.content) {
            updateLivePrice(Number(payload.content.closePrice), Number(payload.content.chgRate) / 100);
          }
          if (payload.type === "transaction" && payload.content?.list) {
            payload.content.list.forEach((trade) => {
              const parsedTime = trade.contDtm ? new Date(`${trade.contDtm.slice(0, 23).replace(" ", "T")}+09:00`).getTime() : Date.now();
              appendTradeTick(Number(trade.contPrice), Number(trade.contQty), Number.isFinite(parsedTime) ? parsedTime : Date.now());
            });
          }
        };
      } else if (marketType === "spot") {
        socket = new WebSocket("wss://ws.kraken.com/v2");
        socket.onopen = () => {
          socket.send(JSON.stringify({
            method: "subscribe",
            params: { channel: "ticker", symbol: [KRAKEN_WS_SYMBOLS[market]], event_trigger: "trades", snapshot: true },
          }));
          socket.send(JSON.stringify({
            method: "subscribe",
            params: { channel: "trade", symbol: [KRAKEN_WS_SYMBOLS[market]], snapshot: true },
          }));
          setLiveStatus("실시간");
        };
        socket.onmessage = (event) => {
          const payload = JSON.parse(event.data);
          if (payload.channel === "ticker" && payload.data?.[0]) {
            updateLivePrice(Number(payload.data[0].last), Number(payload.data[0].change_pct) / 100);
          }
          if (payload.channel === "trade" && payload.data) {
            payload.data.forEach((trade) => appendTradeTick(Number(trade.price), Number(trade.qty), new Date(trade.timestamp).getTime()));
          }
        };
      } else {
        socket = new WebSocket("wss://futures.kraken.com/ws/v1");
        socket.onopen = () => {
          socket.send(JSON.stringify({ event: "subscribe", feed: "ticker", product_ids: [market] }));
          socket.send(JSON.stringify({ event: "subscribe", feed: "trade", product_ids: [market] }));
          setLiveStatus("선물 실시간");
        };
        socket.onmessage = (event) => {
          const payload = JSON.parse(event.data);
          if (payload.feed === "ticker" && payload.product_id === market) {
            updateLivePrice(Number(payload.last), Number(payload.change_pct) / 100);
            setTicker((current) => ({ ...(current || {}), mark_price: Number(payload.markPrice), funding_rate: Number(payload.funding_rate) }));
          }
          if (payload.feed === "trade" && payload.product_id === market) {
            appendTradeTick(Number(payload.price), Number(payload.qty), Number(payload.time));
          }
        };
      }
      socket.onerror = () => setLiveStatus("실시간 오류");
      socket.onclose = () => {
        if (closedByCleanup) return;
        setLiveStatus("재연결 중");
        reconnectTimer = window.setTimeout(connect, 2000);
      };
    };

    connect();
    return () => {
      closedByCleanup = true;
      window.clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, [exchange, market, marketType, timeframe]);

  const estimate = useMemo(() => {
    const lower = Number(form.lower);
    const upper = Number(form.upper);
    const count = Number(form.count);
    if (!lower || !upper || lower >= upper || count < 2) return null;
    const spacing = (upper - lower) / count;
    return { spacing, spacingRate: currentPrice ? (spacing / currentPrice) * 100 : 0, orderAmount: Number(form.capital) / (count + 1) };
  }, [form, currentPrice]);

  function updateForm(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function applyForecast(nextForecast = forecast) {
    if (!nextForecast) return;
    const step = priceStep(currentPrice, exchangeInfo.currency);
    setForm((current) => ({
      ...current,
      lower: Math.floor(nextForecast.lower / step) * step,
      upper: Math.ceil(nextForecast.upper / step) * step,
      count: nextForecast.count,
    }));
  }

  function adjustActiveGrid(nextForecast) {
    if (!nextForecast || !account.grid) return;
    const step = priceStep(currentPrice, exchangeInfo.currency);
    const lower = Math.floor(nextForecast.lower / step) * step;
    const upper = Math.ceil(nextForecast.upper / step) * step;
    const count = nextForecast.count;
    setAccount((current) => {
      if (!current.grid) return current;
      const spacing = (upper - lower) / count;
      const levels = Array.from({ length: count + 1 }, (_, index) => lower + spacing * index);
      const budget = current.grid.capital / levels.length;
      let availableCash = current.cash;
      let availableAsset = current.assetQuantity;
      const orders = [];
      levels.forEach((price) => {
        const quantity = budget / price;
        if (price < currentPrice && availableCash >= budget) {
          orders.push({ side: "BUY", price, quantity, status: "OPEN", costBasis: null });
          availableCash -= budget;
        } else if (price > currentPrice && availableAsset >= quantity) {
          orders.push({ side: "SELL", price, quantity, status: "OPEN", costBasis: currentPrice });
          availableAsset -= quantity;
        }
      });
      const log = { time: new Date(), action: "ADJUST", price: currentPrice, quantity: 0, reason: `예측 기반 재조정 · ${nextForecast.label} · 신뢰도 ${nextForecast.confidence}%` };
      return { ...current, grid: { ...current.grid, lower, upper, count, spacing, orders }, trades: [log, ...current.trades] };
    });
  }

  useEffect(() => {
    if (!autoAdjust || !forecast || lastAutoAdjustRef.current === forecast.candleTime) return;
    if (timeframe === "tick" && lastAutoAdjustRef.current) {
      const elapsed = new Date(forecast.candleTime).getTime() - new Date(lastAutoAdjustRef.current).getTime();
      if (elapsed < 60_000) return;
    }
    lastAutoAdjustRef.current = forecast.candleTime;
    applyForecast(forecast);
    if (account.grid) adjustActiveGrid(forecast);
  }, [autoAdjust, forecast, account.grid, timeframe]);

  function changeMarket(nextMarket) {
    if (account.grid && !window.confirm("종목을 변경하면 현재 그리드와 가상 거래 기록이 초기화됩니다. 변경할까요?")) return;
    setMarket(nextMarket);
    setCandles([]);
    setTicker(null);
    setAccount(initialAccount(exchange));
    setActiveTab("orders");
  }

  function changeExchange(nextExchange) {
    if (account.grid && !window.confirm("거래소를 변경하면 현재 그리드와 가상 거래 기록이 초기화됩니다. 변경할까요?")) return;
    const nextMarket = EXCHANGES[nextExchange].defaultMarket;
    setExchange(nextExchange);
    setMarketType("spot");
    setMarket(nextMarket);
    setCandles([]);
    setTicker(null);
    setAccount(initialAccount(nextExchange));
    setFuturesPosition(null);
    setForm((current) => ({
      ...current,
      lower: "",
      upper: "",
      capital: nextExchange === "bithumb" ? 2_000_000 : 2_000,
    }));
    setActiveTab("orders");
  }

  function changeMarketType(nextType) {
    if (account.grid || futuresPosition) {
      if (!window.confirm("시장 유형을 변경하면 현재 그리드·선물 포지션·가상 거래 기록이 초기화됩니다. 변경할까요?")) return;
    }
    setMarketType(nextType);
    setMarket(nextType === "futures" ? "PF_XBTUSD" : "XBTUSD");
    setCandles([]);
    setTicker(null);
    setAccount(initialAccount("kraken"));
    setFuturesPosition(null);
    setActiveTab("orders");
  }

  function openFuturesPosition(side) {
    const margin = Math.min(Number(futuresMargin), account.cash);
    if (!currentPrice || margin <= 0 || leverage < 1 || leverage > 10) {
      window.alert("증거금과 레버리지를 확인해 주세요.");
      return;
    }
    const notional = margin * leverage;
    const size = notional / currentPrice;
    const maintenanceRate = 0.005;
    const liquidationPrice = side === "LONG"
      ? Math.max(0, currentPrice * (1 - (1 / leverage) + maintenanceRate))
      : currentPrice * (1 + (1 / leverage) - maintenanceRate);
    setAccount((current) => ({
      ...current,
      cash: current.cash - margin,
      trades: [{ time: new Date(), action: side, price: currentPrice, quantity: size, reason: `${leverage}배 가상 선물 포지션 진입` }, ...current.trades],
    }));
    setFuturesPosition({ side, entryPrice: currentPrice, margin, leverage, notional, size, liquidationPrice });
  }

  function closeFuturesPosition(reason = "가상 선물 포지션 종료") {
    if (!futuresPosition) return;
    setAccount((current) => ({
      ...current,
      cash: current.cash + futuresPosition.margin + futuresPnl,
      trades: [{ time: new Date(), action: "CLOSE", price: currentPrice, quantity: futuresPosition.size, reason }, ...current.trades],
    }));
    setFuturesPosition(null);
  }

  useEffect(() => {
    if (!futuresPosition || !currentPrice) return;
    const liquidated = futuresPosition.side === "LONG"
      ? currentPrice <= futuresPosition.liquidationPrice
      : currentPrice >= futuresPosition.liquidationPrice;
    if (liquidated) closeFuturesPosition("예상 청산가 도달로 가상 포지션 청산");
  }, [currentPrice, futuresPosition]);

  function createGrid() {
    const lower = Number(form.lower);
    const upper = Number(form.upper);
    const count = Number(form.count);
    const capital = Math.min(Number(form.capital), account.cash);
    const minimumCapital = exchange === "bithumb" ? 10000 : 10;
    if (!lower || !upper || lower >= upper || count < 2 || count > 100 || capital < minimumCapital || currentPrice <= lower || currentPrice >= upper) {
      window.alert("설정값을 확인해 주세요. 현재가는 범위 안에 있어야 하며 그리드는 2~100개까지 가능합니다.");
      return;
    }
    const spacing = (upper - lower) / count;
    const levels = Array.from({ length: count + 1 }, (_, index) => lower + spacing * index);
    const orderBudget = capital / levels.length;
    const orders = levels.filter((price) => price !== currentPrice).map((price) => ({
      side: price < currentPrice ? "BUY" : "SELL",
      price,
      quantity: orderBudget / price,
      status: "OPEN",
      costBasis: price > currentPrice ? currentPrice : null,
    }));
    const initialAsset = orders.filter((order) => order.side === "SELL").reduce((sum, order) => sum + order.quantity, 0);
    const initialCost = initialAsset * currentPrice;
    if (initialCost > account.cash) return window.alert("선택한 그리드를 운용하기 위한 가상 현금이 부족합니다.");
    const allocation = { time: new Date(), action: "ALLOCATE", price: currentPrice, quantity: initialAsset, reason: `상단 매도 주문을 위한 ${marketInfo.symbol} 초기 배분` };
    setAccount((current) => ({
      ...current,
      cash: current.cash - initialCost,
      assetQuantity: current.assetQuantity + initialAsset,
      grid: { lower, upper, count, spacing, capital, orders, startEquity: current.cash + current.assetQuantity * currentPrice },
      trades: [allocation, ...current.trades],
    }));
  }

  function simulateLatestCandle() {
    if (!account.grid || !candles.length) return;
    const candle = candles.at(-1);
    const returnFromStart = ((equity / account.grid.startEquity) - 1) * 100;
    if (returnFromStart <= -Number(form.lossLimit)) {
      const blocked = { time: new Date(), action: "BLOCK", price: currentPrice, quantity: 0, reason: `손실률 ${returnFromStart.toFixed(2)}%로 손절 한도에 도달했습니다.` };
      setAccount((current) => ({ ...current, grid: null, trades: [blocked, ...current.trades] }));
      return;
    }
    setAccount((current) => {
      let cash = current.cash;
      let assetQuantity = current.assetQuantity;
      let realizedProfit = current.realizedProfit;
      const trades = [...current.trades];
      const orders = current.grid.orders.map((order) => ({ ...order }));
      const newOrders = [];
      for (const order of orders) {
        const fillable = order.status === "OPEN" && ((order.side === "BUY" && candle.low_price <= order.price) || (order.side === "SELL" && candle.high_price >= order.price));
        if (!fillable) continue;
        if (order.side === "BUY") {
          const cost = order.price * order.quantity;
          if (cash < cost) continue;
          cash -= cost;
          assetQuantity += order.quantity;
          newOrders.push({ side: "SELL", price: order.price + current.grid.spacing, quantity: order.quantity, status: "OPEN", costBasis: order.price });
          trades.unshift({ time: new Date(), action: "BUY", price: order.price, quantity: order.quantity, reason: "그리드 매수 체결" });
        } else {
          if (assetQuantity < order.quantity) continue;
          assetQuantity -= order.quantity;
          cash += order.price * order.quantity;
          if (order.costBasis != null) realizedProfit += (order.price - order.costBasis) * order.quantity;
          newOrders.push({ side: "BUY", price: order.price - current.grid.spacing, quantity: order.quantity, status: "OPEN", costBasis: null });
          trades.unshift({ time: new Date(), action: "SELL", price: order.price, quantity: order.quantity, reason: "그리드 매도 체결" });
        }
        order.status = "FILLED";
      }
      for (const order of newOrders) {
        const inRange = order.price >= current.grid.lower && order.price <= current.grid.upper;
        const duplicate = orders.some((existing) => existing.status === "OPEN" && existing.side === order.side && Math.abs(existing.price - order.price) < 1);
        if (inRange && !duplicate) orders.push(order);
      }
      return { ...current, cash, assetQuantity, realizedProfit, trades, grid: { ...current.grid, orders } };
    });
  }

  function stopGrid() {
    setAccount((current) => ({ ...current, grid: null }));
  }

  function resetAccount() {
    setAccount(initialAccount(exchange));
    setActiveTab("orders");
  }

  return (
    <main>
      <header className="topbar">
        <div className="brand"><span className="brand-mark">G</span><div><strong>그리드랩</strong><span>{exchangeInfo.name} 가상매매</span></div></div>
        <div className="market-switcher"><label htmlFor="marketSelect">거래 종목</label><select id="marketSelect" value={market} onChange={(event) => changeMarket(event.target.value)}>{marketOptions.map((value) => <option value={value} key={value}>{MARKETS[value].name} · {MARKETS[value].symbol}/{exchangeInfo.currency}</option>)}</select></div>
        <div className="topbar-actions"><div className="connection"><i /><span>{connection} · {liveStatus}</span></div><button className="icon-button" onClick={loadMarketData} aria-label="시세 새로고침">↻</button></div>
      </header>

      <nav className="exchange-tabs" aria-label="거래소 선택">
        {Object.entries(EXCHANGES).map(([value, item]) => <button key={value} className={exchange === value ? "active" : ""} onClick={() => changeExchange(value)}>{item.name}</button>)}
      </nav>

      <section className="hero">
        <div><p className="eyebrow">PAPER TRADING</p><h1>{marketInfo.symbol} 그리드 전략</h1><p>실제 주문 없이 가격 구간과 체결 흐름을 검증하세요.</p></div>
        <div className="hero-status"><span>{exchangeInfo.name} 운용 상태</span><strong>{account.grid ? "운영 중" : "미설정"}</strong><small>{account.grid ? `그리드 ${account.grid.count}개 · 간격 ${money(account.grid.spacing, exchangeInfo.currency)}` : `${marketInfo.name} 그리드를 생성해 주세요.`}</small></div>
      </section>

      <section className="notice"><strong>가상매매 전용</strong><span>이 앱은 실제 주문을 전송하지 않으며, API 비밀키를 사용하지 않습니다.</span></section>
      <section className="summary-grid">
        <SummaryCard primary label={`${marketInfo.symbol}/${exchangeInfo.currency} 현재가`} value={currentPrice ? money(currentPrice, exchangeInfo.currency) : "-"} detail={ticker ? `${ticker.signed_change_rate >= 0 ? "+" : ""}${(ticker.signed_change_rate * 100).toFixed(2)}%` : "-"} detailClass={ticker?.signed_change_rate >= 0 ? "buy" : "sell"} />
        <SummaryCard label="가상 평가자산" value={money(equity, exchangeInfo.currency)} detail={`수익률 ${(((equity / exchangeInfo.startingCash) - 1) * 100).toFixed(2)}%`} />
        <SummaryCard label="그리드 실현손익" value={money(account.realizedProfit, exchangeInfo.currency)} detail="체결된 매도 기준" />
        <SummaryCard label="완료 거래" value={`${completedTrades}회`} detail={`활성 주문 ${activeOrders.length}개`} />
      </section>

      <section className="workspace">
        <article className="panel chart-panel">
          <div className="panel-heading"><div><h2>가격과 그리드</h2><p>{TIMEFRAMES[timeframe].label} 캔들 · 거래량 · 활성 주문 구간</p></div><div className="legend"><span><i className="price" />상승</span><span><i className="sell-line" />하락</span><span><i className="buy-line" />그리드</span></div></div>
          <div className="timeframe-tabs" role="tablist" aria-label="차트 시간봉">
            {Object.entries(TIMEFRAMES).map(([value, item]) => <button key={value} className={timeframe === value ? "active" : ""} onClick={() => setTimeframe(value)}>{item.label}</button>)}
          </div>
          <div className="chart-wrap"><GridChart candles={candles} activeOrders={activeOrders} currentPrice={currentPrice} currency={exchangeInfo.currency} dataKey={`${exchange}-${market}-${timeframe}`} /></div>
        </article>
        <aside className="panel settings-panel">
          <div className="panel-heading"><div><h2>그리드 설정</h2><p>현재가를 포함하는 범위를 입력하세요.</p></div></div>
          <div className="forecast-card">
            <div className="forecast-heading">
              <div><span>적응형 그리드 분석</span><strong>{forecast?.label || "분석 대기"}</strong></div>
              <label className="auto-switch"><input type="checkbox" checked={autoAdjust} onChange={(event) => setAutoAdjust(event.target.checked)} /><span>자동 조정</span></label>
            </div>
            {forecast ? <>
              <div className="forecast-grid">
                <div><span>패턴 신뢰도</span><strong>{forecast.confidence}%</strong></div>
                <div><span>예상 중심가</span><strong>{money(forecast.center, exchangeInfo.currency)}</strong></div>
                <div><span>추천 범위</span><strong>{money(forecast.lower, exchangeInfo.currency)} ~ {money(forecast.upper, exchangeInfo.currency)}</strong></div>
                <div><span>추천 그리드</span><strong>{forecast.count}개</strong></div>
              </div>
              <p>{forecast.reason}. 미래 가격을 보장하지 않습니다.</p>
              <button className="forecast-apply" onClick={() => { applyForecast(); if (account.grid) adjustActiveGrid(forecast); }}>
                {account.grid ? "현재 그리드 재조정" : "추천값 적용"}
              </button>
            </> : <p>분석을 위해 최소 50개의 캔들이 필요합니다.</p>}
          </div>
          <div className="form-grid">
            <Field label="하단 가격" value={form.lower} unit={exchangeInfo.currency} money onChange={(value) => updateForm("lower", value)} />
            <Field label="상단 가격" value={form.upper} unit={exchangeInfo.currency} money onChange={(value) => updateForm("upper", value)} />
            <Field label="그리드 개수" value={form.count} unit="개" min="2" max="100" onChange={(value) => updateForm("count", value)} />
            <Field label="운용 금액" value={form.capital} unit={exchangeInfo.currency} min={exchange === "bithumb" ? "10000" : "10"} money onChange={(value) => updateForm("capital", value)} />
            <Field label="손절 한도" value={form.lossLimit} unit="%" min="1" max="30" onChange={(value) => updateForm("lossLimit", value)} />
          </div>
          <div className="estimate"><span>예상 그리드 간격</span><strong>{estimate ? money(estimate.spacing, exchangeInfo.currency) : "-"}</strong><small>{estimate ? `현재가 대비 ${estimate.spacingRate.toFixed(2)}% · 주문당 약 ${money(estimate.orderAmount, exchangeInfo.currency)}` : "설정값을 확인해 주세요."}</small></div>
          <div className="button-stack"><button className="primary-button" disabled={!currentPrice || !!account.grid} onClick={createGrid}>가상 그리드 시작</button><button className="secondary-button" disabled={!account.grid} onClick={simulateLatestCandle}>최근 봉 가상 체결</button><button className="danger-button" disabled={!account.grid} onClick={stopGrid}>그리드 중지</button></div>
        </aside>
      </section>

      <section className="panel details-panel">
        <div className="details-header"><div className="tabs" role="tablist"><button className={`tab ${activeTab === "orders" ? "active" : ""}`} onClick={() => setActiveTab("orders")}>활성 주문 <span>{activeOrders.length}</span></button><button className={`tab ${activeTab === "trades" ? "active" : ""}`} onClick={() => setActiveTab("trades")}>거래 기록 <span>{account.trades.length}</span></button></div><button className="text-button" onClick={resetAccount}>가상 계좌 초기화</button></div>
        {activeTab === "orders" ? <OrdersTable orders={activeOrders} currency={exchangeInfo.currency} /> : <TradesTable trades={account.trades} currency={exchangeInfo.currency} />}
      </section>
    </main>
  );
}

function SummaryCard({ label, value, detail, primary, detailClass = "" }) {
  return <article className={`summary-card ${primary ? "primary" : ""}`}><span>{label}</span><strong>{value}</strong><small className={detailClass}>{detail}</small></article>;
}

function Field({ label, value, unit, onChange, min = "1", max, money = false }) {
  return <label><span>{label}</span><div className="input-with-unit"><input type={money ? "text" : "number"} inputMode={money ? "numeric" : undefined} value={money ? commaNumber(value) : value} min={money ? undefined : min} max={money ? undefined : max} onChange={(event) => onChange(money ? numericValue(event.target.value) : event.target.value)} /><em>{unit}</em></div></label>;
}

function OrdersTable({ orders, currency }) {
  return <div className="tab-panel active"><div className="table-wrap"><table><thead><tr><th>구분</th><th>그리드 가격</th><th>수량</th><th>상태</th></tr></thead><tbody>{orders.length ? [...orders].sort((a, b) => b.price - a.price).map((order, index) => <tr key={`${order.side}-${order.price}-${index}`}><td className={order.side === "BUY" ? "buy" : "sell"}>{sideText(order.side)}</td><td>{money(order.price, currency)}</td><td>{quantityText(order.quantity)}</td><td>대기</td></tr>) : <tr><td colSpan="4" className="empty">활성 그리드가 없습니다.</td></tr>}</tbody></table></div></div>;
}

function TradesTable({ trades, currency }) {
  return <div className="tab-panel active"><div className="table-wrap"><table><thead><tr><th>시간</th><th>행동</th><th>가격</th><th>수량</th><th>사유</th></tr></thead><tbody>{trades.length ? trades.map((trade, index) => <tr key={`${trade.time.getTime()}-${index}`}><td>{trade.time.toLocaleTimeString("ko-KR")}</td><td className={trade.action === "BUY" ? "buy" : trade.action === "SELL" ? "sell" : ""}>{actionText(trade.action)}</td><td>{money(trade.price, currency)}</td><td>{quantityText(trade.quantity)}</td><td>{trade.reason}</td></tr>) : <tr><td colSpan="5" className="empty">아직 거래 기록이 없습니다.</td></tr>}</tbody></table></div></div>;
}

function GridChart({ candles, activeOrders, currentPrice, currency, dataKey }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const volumeSeriesRef = useRef(null);
  const priceLinesRef = useRef([]);
  const measureLinesRef = useRef([]);
  const dataIdentityRef = useRef(null);
  const measureEnabledRef = useRef(false);
  const measurePointsRef = useRef([]);
  const [measureEnabled, setMeasureEnabled] = useState(false);
  const [measurePoints, setMeasurePoints] = useState([]);

  useEffect(() => {
    measureEnabledRef.current = measureEnabled;
    measurePointsRef.current = measurePoints;
  }, [measureEnabled, measurePoints]);

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      width: containerRef.current.clientWidth,
      height: 520,
      layout: {
        background: { type: ColorType.Solid, color: "#0c0f14" },
        textColor: "#8b93a7",
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: "#171b23" },
        horzLines: { color: "#171b23" },
      },
      rightPriceScale: { borderColor: "#252a35" },
      timeScale: { borderColor: "#252a35", timeVisible: true, secondsVisible: false },
      crosshair: {
        vertLine: { color: "#596173", labelBackgroundColor: "#252a35" },
        horzLine: { color: "#596173", labelBackgroundColor: "#252a35" },
      },
      localization: {
        locale: "ko-KR",
        timeFormatter: (time) => koreanDateTime.format(timestampToDate(time)),
        priceFormatter: (price) => currency === "KRW"
          ? Math.round(price).toLocaleString("ko-KR")
          : Number(price).toLocaleString("en-US", { minimumFractionDigits: price < 10 ? 4 : 2, maximumFractionDigits: price < 10 ? 4 : 2 }),
      },
      timeScale: {
        borderColor: "#252a35",
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time, tickMarkType) => tickMarkType <= 2
          ? koreanDate.format(timestampToDate(time))
          : koreanDateTime.format(timestampToDate(time)),
      },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#25c2a0",
      downColor: "#f04452",
      borderUpColor: "#25c2a0",
      borderDownColor: "#f04452",
      wickUpColor: "#25c2a0",
      wickDownColor: "#f04452",
      priceLineVisible: false,
      priceScaleId: "right",
    });
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("volume").applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
    });
    chart.priceScale("right").applyOptions({
      scaleMargins: { top: 0.08, bottom: 0.25 },
    });
    chartRef.current = chart;
    seriesRef.current = series;
    volumeSeriesRef.current = volumeSeries;
    const handleChartClick = (param) => {
      if (!measureEnabledRef.current || !param.point || !param.time) return;
      const price = series.coordinateToPrice(param.point.y);
      if (!Number.isFinite(price)) return;
      const point = { price, time: typeof param.time === "number" ? param.time : Date.UTC(param.time.year, param.time.month - 1, param.time.day) / 1000 };
      const currentPoints = measurePointsRef.current;
      const nextPoints = currentPoints.length >= 2 ? [point] : [...currentPoints, point];
      setMeasurePoints(nextPoints);
      if (nextPoints.length === 2) setMeasureEnabled(false);
    };
    chart.subscribeClick(handleChartClick);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) chart.applyOptions({ width });
    });
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      chart.unsubscribeClick(handleChartClick);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      volumeSeriesRef.current = null;
      priceLinesRef.current = [];
      measureLinesRef.current = [];
      dataIdentityRef.current = null;
    };
  }, [currency]);

  useEffect(() => {
    if (!seriesRef.current || !candles.length) return;
    const candleData = candles.map((candle) => ({
      time: Math.floor(new Date(candle.candle_date_time_utc).getTime() / 1000),
      open: candle.opening_price,
      high: candle.high_price,
      low: candle.low_price,
      close: candle.trade_price,
    }));
    const nextIdentity = dataKey;
    const shouldFitContent = dataIdentityRef.current !== nextIdentity;
    const visibleRange = shouldFitContent ? null : chartRef.current?.timeScale().getVisibleLogicalRange();
    seriesRef.current.setData(candleData);
    volumeSeriesRef.current?.setData(candles.map((candle, index) => ({
      time: candleData[index].time,
      value: candle.candle_acc_trade_volume,
      color: candle.trade_price >= candle.opening_price ? "rgba(37, 194, 160, .45)" : "rgba(240, 68, 82, .45)",
    })));
    dataIdentityRef.current = nextIdentity;
    if (shouldFitContent) {
      chartRef.current?.timeScale().fitContent();
    } else if (visibleRange) {
      chartRef.current?.timeScale().setVisibleLogicalRange(visibleRange);
    }
  }, [candles, currency, dataKey]);

  useEffect(() => {
    if (!seriesRef.current) return;
    priceLinesRef.current.forEach((line) => seriesRef.current.removePriceLine(line));
    priceLinesRef.current = [];
    activeOrders.forEach((order) => {
      const line = seriesRef.current.createPriceLine({
        price: order.price,
        color: order.side === "BUY" ? "#3182f6" : "#f04452",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: sideText(order.side),
      });
      priceLinesRef.current.push(line);
    });
    if (currentPrice) {
      priceLinesRef.current.push(seriesRef.current.createPriceLine({
        price: currentPrice,
        color: "#25c2a0",
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: "현재가",
      }));
    }
  }, [activeOrders, currentPrice]);

  useEffect(() => {
    if (!seriesRef.current) return;
    measureLinesRef.current.forEach((line) => seriesRef.current.removePriceLine(line));
    measureLinesRef.current = measurePoints.map((point, index) => seriesRef.current.createPriceLine({
      price: point.price,
      color: index === 0 ? "#f5b942" : "#a876ff",
      lineWidth: 2,
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: true,
      title: index === 0 ? "측정 시작" : "측정 종료",
    }));
  }, [measurePoints, currency]);

  const measurement = measurePoints.length === 2 ? {
    difference: measurePoints[1].price - measurePoints[0].price,
    rate: ((measurePoints[1].price / measurePoints[0].price) - 1) * 100,
    duration: Math.abs(measurePoints[1].time - measurePoints[0].time),
  } : null;

  function resetMeasurement() {
    setMeasurePoints([]);
    setMeasureEnabled(true);
  }

  return <div className="chart-measure-layout">
    <div className="measure-toolbar">
      <button className={measureEnabled ? "active" : ""} onClick={() => measureEnabled ? setMeasureEnabled(false) : resetMeasurement()}>
        {measureEnabled ? "측정 중 · 지점 선택" : measurePoints.length ? "다시 측정" : "가격 차이 측정"}
      </button>
      {measurePoints.length > 0 && <button className="clear-measure" onClick={() => { setMeasureEnabled(false); setMeasurePoints([]); }}>측정 지우기</button>}
      {measureEnabled && <span>{measurePoints.length === 0 ? "첫 번째 지점을 클릭하세요." : "두 번째 지점을 클릭하세요."}</span>}
    </div>
    <div ref={containerRef} className={`tradingview-chart ${measureEnabled ? "measuring" : ""}`} aria-label="TradingView 가상자산 그리드 차트" />
    {measurement && <div className="measure-result">
      <div><span>시작 가격</span><strong>{money(measurePoints[0].price, currency)}</strong></div>
      <div><span>종료 가격</span><strong>{money(measurePoints[1].price, currency)}</strong></div>
      <div><span>가격 차이</span><strong className={measurement.difference >= 0 ? "buy" : "sell"}>{measurement.difference >= 0 ? "+" : ""}{money(measurement.difference, currency)}</strong></div>
      <div><span>등락률</span><strong className={measurement.rate >= 0 ? "buy" : "sell"}>{measurement.rate >= 0 ? "+" : ""}{measurement.rate.toFixed(2)}%</strong></div>
      <div><span>경과 시간</span><strong>{formatDuration(measurement.duration)}</strong></div>
    </div>}
  </div>;
}

function formatDuration(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [days && `${days}일`, hours && `${hours}시간`, minutes && `${minutes}분`].filter(Boolean).join(" ") || "0분";
}
