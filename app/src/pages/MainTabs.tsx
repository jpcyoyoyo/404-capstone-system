import React from 'react';
import {
  IonTabs, IonTabBar, IonTabButton, IonIcon, IonLabel, IonRouterOutlet, IonBadge,
} from '@ionic/react';
import { Route, Redirect, RouteComponentProps } from 'react-router-dom';
import {
  gridOutline, pulseOutline, optionsOutline, waterOutline, ellipsisHorizontalOutline,
} from 'ionicons/icons';

import Dashboard    from './Dashboard';
import LiveMonitor  from './LiveMonitor';
import MetricDetail from './MetricDetail';
import Schedules    from './Schedules';
import Records      from './Records';
import Alerts       from './Alerts';
import AlertDetail  from './AlertDetail';
import Controls     from './Controls';
import Fertigation  from './Fertigation';
import Energy       from './Energy';
import Settings     from './Settings';
import Profile      from './Profile';
import AppSettings  from './AppSettings';
import More         from './More';
import Calibration  from './Calibration';
import { useGreenhouse } from '../providers/GreenhouseProvider';
import SideNav from '../components/SideNav';
import KioskRail from '../components/KioskRail';
import { useAuth } from '../contexts/AuthContext';
import { kioskHome } from '../components/kioskIdle';

/** On the greenhouse display the wall display is Home: the phone's Overview and More open it instead. */
const homeOr = (C: React.ComponentType<RouteComponentProps>, kiosk: boolean) =>
  (p: RouteComponentProps) => (kiosk ? <Redirect to={kioskHome()} /> : <C {...p} />);

const MainTabs: React.FC = () => {
  const { unackedCount } = useGreenhouse();
  const { isKiosk } = useAuth();

  // Phones: bottom tab bar. From 992px wide (a desktop browser) the tab bar is hidden and SideNav
  // is shown beside the pages instead (theme/layout.css); the routes are the same either way.
  // Signed in on the greenhouse display: KioskRail at any width, no tab bar (14 Dec 2026).
  return (
    <div className={`ion-page sg-shell${isKiosk ? ' sg-kiosk-shell' : ''}`}>
    {isKiosk ? <KioskRail /> : <SideNav />}
    <div className="sg-shell-main">
    <IonTabs>
      <IonRouterOutlet>
        <Route exact path="/tabs/dashboard"              render={homeOr(Dashboard, isKiosk)} />
        <Route exact path="/tabs/live-monitor"           component={LiveMonitor} />
        <Route exact path="/tabs/live-monitor/metric/:id" component={MetricDetail} />
        <Route exact path="/tabs/schedules"              component={Schedules} />
        <Route exact path="/tabs/records"                component={Records} />
        <Route exact path="/tabs/alerts"                 component={Alerts} />
        <Route exact path="/tabs/alert-detail/:id"       component={AlertDetail} />
        <Route exact path="/tabs/controls"               component={Controls} />
        <Route exact path="/tabs/fertigation"            component={Fertigation} />
        <Route exact path="/tabs/energy"                 component={Energy} />
        <Route exact path="/tabs/calibration"            component={Calibration} />
        <Route exact path="/tabs/settings"               component={Settings} />
        <Route exact path="/tabs/profile"               component={Profile} />
        <Route exact path="/tabs/app-settings"          component={AppSettings} />
        <Route exact path="/tabs/more"                  render={homeOr(More, isKiosk)} />
        <Route exact path="/tabs">
          <Redirect to={isKiosk ? kioskHome() : '/tabs/dashboard'} />
        </Route>
      </IonRouterOutlet>

      <IonTabBar slot="bottom">
        <IonTabButton tab="dashboard" href="/tabs/dashboard">
          <IonIcon icon={gridOutline} />
          <IonLabel>Home</IonLabel>
        </IonTabButton>

        <IonTabButton tab="live-monitor" href="/tabs/live-monitor">
          <IonIcon icon={pulseOutline} />
          <IonLabel>Live</IonLabel>
        </IonTabButton>

        <IonTabButton tab="controls" href="/tabs/controls">
          <IonIcon icon={optionsOutline} />
          <IonLabel>Control</IonLabel>
        </IonTabButton>

        <IonTabButton tab="fertigation" href="/tabs/fertigation">
          <IonIcon icon={waterOutline} />
          <IonLabel>Nutrients</IonLabel>
        </IonTabButton>

        <IonTabButton tab="more" href="/tabs/more">
          <IonIcon icon={ellipsisHorizontalOutline} />
          <IonLabel>More</IonLabel>
          {unackedCount > 0 && <IonBadge key={unackedCount} className="sg-pop" color="danger">{unackedCount}</IonBadge>}
        </IonTabButton>
      </IonTabBar>
    </IonTabs>
    </div>
    </div>
  );
};

export default MainTabs;
