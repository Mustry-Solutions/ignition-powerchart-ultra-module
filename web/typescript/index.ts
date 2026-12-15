import { ComponentRegistry } from '@inductiveautomation/perspective-client';
import { PowerChartUltra, PowerChartUltraMeta } from './component/PowerChartUltra';
import { PowerChartTimeRange, PowerChartTimeRangeMeta } from './component/TimeRange';

import './scss/powerchart.scss';

export { PowerChartUltra, PowerChartTimeRange };

ComponentRegistry.register(new PowerChartUltraMeta());
ComponentRegistry.register(new PowerChartTimeRangeMeta());
