import React from 'react';
import { Tooltip } from '@mui/material';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';

export interface InfoTooltipProps {
  title: React.ReactNode;
}

/** Small inline info icon that reveals a longer explanation on hover/focus, keeping the label next to it short. */
const InfoTooltip: React.FC<InfoTooltipProps> = ({ title }) => (
  <Tooltip title={title}>
    <InfoOutlinedIcon
      tabIndex={0}
      aria-label="More info"
      fontSize="inherit"
      sx={{ verticalAlign: 'text-bottom', ml: 0.5, color: 'text.secondary', cursor: 'help' }}
    />
  </Tooltip>
);

export default InfoTooltip;
