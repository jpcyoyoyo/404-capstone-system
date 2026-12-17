import React from 'react';
import { useGreenhouse } from '../providers/GreenhouseProvider';
import { debugModeLine, timeAgo } from './format';
import { DEBUG_MODE_END, DEBUG_MODE_TEXT } from '../contract/codes';

/** One line under the header that says when the data is not live (demo, offline, debug mode, controller down). */
const StatusBanner: React.FC = () => {
  const gh = useGreenhouse();
  if (gh.mode === 'demo') {
    return (
      <div className="sg-banner-warn" style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px' }}>
        <span className="sg-pill sg-pill-warn" style={{ fontSize: 10 }}>DEMO</span>
        <span style={{ lineHeight: 1.35 }}>Simulated · nothing reaches the greenhouse</span>
      </div>
    );
  }
  if (gh.link === 'offline' || !gh.ready) {
    return (
      <div className="sg-banner-offline" style={{ marginBottom: 12 }}>
        {gh.ready ? `Offline — last known values from ${timeAgo(gh.lastUpdate)}. Controls are disabled.` : 'Connecting to the controller…'}
      </div>
    );
  }
  if (gh.debugMode) {
    const when = debugModeLine(gh.debugMode);
    return (
      <div className="sg-banner-warn" data-testid="debug-banner" style={{ marginBottom: 12, display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 12px' }}>
        <span className="sg-pill sg-pill-warn" style={{ fontSize: 10, flexShrink: 0, marginTop: 1 }}>DEBUG</span>
        <span style={{ lineHeight: 1.4 }}>
          <b>Debug mode{when ? ` ${when}` : ''}.</b> {DEBUG_MODE_TEXT} Controls are disabled. {DEBUG_MODE_END}
        </span>
      </div>
    );
  }
  if (gh.error && !gh.controllerOnline) {
    return (
      <div className="sg-banner-offline" style={{ marginBottom: 12 }}>
        Controller not answering ({gh.error}). Showing values from {timeAgo(gh.lastUpdate)}; controls are disabled.
      </div>
    );
  }
  if (!gh.controllerOnline) {
    return (
      <div className="sg-banner-crit" style={{ marginBottom: 12 }}>
        The control service is not reporting. Readings may be stale; automatic control may be stopped.
      </div>
    );
  }
  if (gh.link === 'remote') {
    return (
      <div className="sg-banner-warn" style={{ marginBottom: 12 }}>
        Remote view via the cloud — data may lag a few minutes{gh.canCommand ? '' : '; controls work only on the greenhouse network'}.
      </div>
    );
  }
  return null;
};

export default StatusBanner;
