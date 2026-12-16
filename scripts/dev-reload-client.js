(() => {
  const initial = new URL(document.currentScript.src).searchParams.get('v');
  let reportedFailure = false;
  async function check() {
    try {
      const response = await fetch('/__dev/version', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const version = await response.text();
      if (!/^[a-f0-9]{64}$/.test(version)) throw new Error('Invalid reload version');
      if (version !== initial) {
        location.reload();
        return;
      }
      if (reportedFailure) console.info('Local UI reload monitoring restored.');
      reportedFailure = false;
    } catch (error) {
      if (!reportedFailure) console.warn('Local UI reload monitoring unavailable:', error.message);
      reportedFailure = true;
    }
    setTimeout(check, 1500);
  }
  setTimeout(check, 1500);
})();
