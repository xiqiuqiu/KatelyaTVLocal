'use client';

import { Heart } from 'lucide-react';

type PlayFavoriteButtonProps = {
  favorited: boolean;
  onToggle: () => void;
};

function FavoriteIcon({ filled }: { filled: boolean }) {
  return (
    <Heart
      aria-hidden
      className={
        filled
          ? 'h-4 w-4 fill-current text-[rgb(var(--ui-critical))]'
          : 'h-4 w-4 text-[rgb(var(--ui-text-muted))]'
      }
    />
  );
}

export default function PlayFavoriteButton({
  favorited,
  onToggle,
}: PlayFavoriteButtonProps) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className='ui-secondary-button'
      aria-pressed={favorited}
      aria-label={favorited ? '取消收藏' : '收藏影片'}
      type='button'
    >
      <FavoriteIcon filled={favorited} />
      <span>{favorited ? '已收藏' : '收藏'}</span>
    </button>
  );
}
