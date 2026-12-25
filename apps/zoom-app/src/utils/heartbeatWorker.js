// The worker half of heartbeat.js: a timer the browser does not hold back while
// the page is covered. The page sends the interval, and ends it with terminate().
self.onmessage = ({ data: ms }) => {
  setInterval(() => self.postMessage(null), ms);
};
