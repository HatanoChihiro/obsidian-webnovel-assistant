/**
 * 工具函数统一导出
 */

// 格式化工具
export { hexToRgba, formatTime, formatCount } from './format';

// 验证工具
export {
	parseGoal
} from './validation';

// 平台检测工具
export {
	isDesktop,
	isMobile,
	getPlatformTier
} from './platform';
