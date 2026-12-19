// The chart draws these zones in the same coordinate space as the candles.
export function orderBlockOverlay(chart, series) {
  let blocks = [];
  let requestUpdate;
  const renderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        for (const block of blocks) {
          const x = chart.timeScale().timeToCoordinate(Date.parse(block.originAt) / 1000);
          const top = series.priceToCoordinate(block.high);
          const bottom = series.priceToCoordinate(block.low);
          if (x === null || top === null || bottom === null || x >= mediaSize.width
              || bottom < 0 || top > mediaSize.height) continue;

          const left = Math.max(0, x);
          const width = mediaSize.width - left;
          const bullish = block.side === 'buy';
          context.fillStyle = bullish ? '#37dbad26' : '#ff688e26';
          context.strokeStyle = bullish ? '#37dbadb0' : '#ff688eb0';
          context.lineWidth = 1;
          context.fillRect(left, top, width, Math.max(1, bottom - top));
          context.strokeRect(left, top, width, Math.max(1, bottom - top));
        }
      });
    },
  };
  const view = { zOrder: () => 'bottom', renderer: () => renderer };
  return {
    attached({ requestUpdate: redraw }) { requestUpdate = redraw; },
    detached() { requestUpdate = undefined; },
    paneViews() { return [view]; },
    setBlocks(next) {
      blocks = next;
      requestUpdate?.();
    },
  };
}
