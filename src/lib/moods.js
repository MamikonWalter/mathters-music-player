import lofiImage from '../assets/moods/lofi.jpg'
import phonkImage from '../assets/moods/phonk.jpg'
import jazzImage from '../assets/moods/jazz.jpg'
import rockImage from '../assets/moods/rock.jpg'
import soundtrackImage from '../assets/moods/soundtrack.jpg'
import hitsImage from '../assets/moods/hits.jpg'

export const MOODS = [
  {
    id: 'lofi',
    title: 'Lo-Fi для работы',
    sub: 'Спокойный фон',
    query: 'lofi hip hop mix',
    image: lofiImage,
    g1: '#dfe8da',
    g2: '#b4c9ac',
  },
  {
    id: 'phonk',
    title: 'Ночной драйв',
    sub: 'Phonk и синты',
    query: 'phonk mix',
    image: phonkImage,
    g1: '#ded9ea',
    g2: '#b1a9cf',
  },
  {
    id: 'jazz',
    title: 'Ночной джаз',
    sub: 'Вечерний лаунж',
    query: 'jazz classics',
    image: jazzImage,
    g1: '#f1e4c9',
    g2: '#d9bd8d',
  },
  {
    id: 'rock',
    title: 'Русский рок',
    sub: 'Легенды и хиты',
    query: 'русский рок хиты',
    image: rockImage,
    g1: '#ecd8ca',
    g2: '#cba68e',
  },
  {
    id: 'soundtrack',
    title: 'Кино и саундтреки',
    sub: 'Эпичные темы',
    query: 'Hans Zimmer soundtracks',
    image: soundtrackImage,
    g1: '#d5e2e8',
    g2: '#a4c1ce',
  },
  {
    id: 'hits',
    title: 'Хиты 2000-х',
    sub: 'Ностальгия',
    query: '2000s hits',
    image: hitsImage,
    g1: '#eed9e0',
    g2: '#d0a6b4',
  },
]
