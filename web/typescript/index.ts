import { ComponentRegistry } from '@inductiveautomation/perspective-client';
import { PowerChartUltra, PowerChartUltraMeta } from './component/PowerChartUltra';

import './scss/powerchart.scss';

export { PowerChartUltra };

ComponentRegistry.register(new PowerChartUltraMeta());
