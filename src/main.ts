import Phaser from 'phaser';
import { VIEW } from './game/constants';
import { GameScene } from './scenes/GameScene';

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'app',
  width: VIEW.width,
  height: VIEW.height,
  backgroundColor: '#070a0e',
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  render: {
    antialias: true,
    roundPixels: false,
  },
  scene: [GameScene],
});
