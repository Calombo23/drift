// "Build your first engine": each step is a whole program, tested by the test suite
const LESSON = [
  { title: 'Put a board on the screen', text: ['A chess engine starts with a board. The library <code>chess.drift</code> already knows the rules, so you can use it straight away.', '<code>var b: Board</code> makes a board, <code>set_start</code> puts the pieces on it, and <code>show</code> prints it. Capital letters are White.'],
    tryit: 'Swap the last line for show(b) twice with play_text(b, "e2e4") in between.', want: /R N B Q K B N R/, code: `use "chess.drift"

fn main()
  var b: Board
  set_start(b)
  show(b)
end
` },
  { title: 'List every legal move', text: ['An engine chooses among legal moves, so it needs a list of them. <code>legal_moves(b, l)</code> fills <code>l</code>: <code>l.n</code> is how many there are, and <code>l.m</code> holds them.', 'Arrows store values: <code>5 -> x</code>. <code>0 upto l.n</code> counts from 0 and stops before <code>l.n</code>.'],
    tryit: 'Play e2e4 first. How many moves does Black have?', want: /20 moves/, code: `use "chess.drift"

fn main()
  var b: Board
  set_start(b)
  var l: Moves
  legal_moves(b, l)
  each i in 0 upto l.n
    write_move(l.m[i])
    write(" ")
  end
  say("")
  say("{l.n} moves")
end
` },
  { title: 'Score a position', text: ['The engine must know who is doing well. The simplest way is counting pieces: a pawn is worth 100, a knight 320, and so on.', '<code>fn material[us: Side]</code> is compiled twice, once for each side. The score is always for the side <code>us</code>: above 0 means it is ahead. Here White is missing a knight.'],
    tryit: 'Change what a queen is worth. Which scores move?', want: /White: -320[^]*Black: 320/, code: `use "chess.drift"

#                       pawn knight bishop rook queen king none
table VALUE[p: Piece]: int = [100, 320, 330, 500, 950, 0, 0]

fn material[us: Side](b: Board): int
  0 -> score
  each p in PAWN to QUEEN
    count(b.piece[p] & b.side[us]) * VALUE[p] ->+ score
    count(b.piece[p] & b.side[1 - us]) * VALUE[p] ->- score
  end
  return score
end

fn main()
  var b: Board
  set_fen(b, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1", 0)
  show(b)
  say("White: {material[WHITE](b)}")
  say("Black: {material[BLACK](b)}")
end
` },
  { title: 'Look ahead with minimax', text: ['Now the engine thinks: "if I go there, you go there". It tries every move, then every answer, and assumes both sides pick their best. That is <strong>minimax</strong>.', 'You only describe the game in a <code>search</code> block, and Drift writes the search. <code>leaf</code> scores the end of a line, and <code>none</code> handles checkmate and stalemate.', 'In this position White can mate in one. The engine finds it.'],
    tryit: 'Change the depth from 3 to 1. Does it still find the mate? Why?', want: /a1a8/, code: `use "chess.drift"

table VALUE[p: Piece]: int = [100, 320, 330, 500, 950, 0, 0]

fn material[us: Side](b: Board): int
  0 -> score
  each p in PAWN to QUEEN
    count(b.piece[p] & b.side[us]) * VALUE[p] ->+ score
    count(b.piece[p] & b.side[1 - us]) * VALUE[p] ->- score
  end
  return score
end

search think(b: Board)
  moves l: Moves
    gen[us, ALL](b, l)
  end
  play m
    play[us](b, m)
  end
  none
    return if in_check[us](b) then ply - 31000 else 0
  end
  leaf
    return material[us](b)
  end
end

fn main()
  var b: Board
  set_fen(b, "6k1/5ppp/8/8/8/8/8/R3K3 w Q - 0 1", 0)
  show(b)
  think[b.turn, MINIMAX](b, 3) -> score
  write("Best move ")
  write_move(think_move)
  say("  score {score}  positions {think_nodes}")
end
` },
  { title: 'Skip hopeless moves', text: ['Minimax checks far too much. If a move is already proven bad, there is no need to know <em>how</em> bad. Skipping it is called <strong>pruning</strong>, and it never changes the answer.', 'You change one word: <code>PVS</code> instead of <code>MINIMAX</code>. The <code>order</code> part tries captures first, which makes pruning work much better.'],
    tryit: 'Delete the whole order part. What happens to the number of positions?', want: /minimax[^]*pvs/, code: `use "chess.drift"

table VALUE[p: Piece]: int = [100, 320, 330, 500, 950, 0, 0]

fn material[us: Side](b: Board): int
  0 -> score
  each p in PAWN to QUEEN
    count(b.piece[p] & b.side[us]) * VALUE[p] ->+ score
    count(b.piece[p] & b.side[1 - us]) * VALUE[p] ->- score
  end
  return score
end

search think(b: Board)
  moves l: Moves
    gen[us, ALL](b, l)
  end
  play m
    play[us](b, m)
  end
  none
    return if in_check[us](b) then ply - 31000 else 0
  end
  leaf
    return material[us](b)
  end
  order m
    return VALUE[b.at[m >> 6 & 63]] * 10 - VALUE[b.at[m & 63]] / 10
  end
end

fn main()
  var b: Board
  set_fen(b, "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 0)
  think[b.turn, MINIMAX](b, 3) -> score
  say("minimax  score {score}  positions {think_nodes}")
  think[b.turn, PVS](b, 3) -> score
  say("pvs      score {score}  positions {think_nodes}")
end
` },
  { title: 'Teach it where pieces belong', text: ['With material alone, every quiet move looks the same, so the opening is random. A small bonus for the centre fixes that.', 'The score also stops in the middle of a fight: it may count a won queen and miss that it is taken back. <code>calm</code> keeps looking at captures until things settle down.'],
    tryit: 'Make the centre bonus 50 instead of 6. Does the first move change?', want: /Best move/, code: `use "chess.drift"

table VALUE[p: Piece]: int = [100, 320, 330, 500, 950, 0, 0]
# 0 on the edge, up to 6 in the centre
table CENTRE[s: 64]: int = min(s & 7, 7 - (s & 7)) + min(s >> 3, 7 - (s >> 3))

fn evaluate[us: Side](b: Board): int
  0 -> score
  each p in PAWN to QUEEN
    each s in b.piece[p] & b.side[us]
      VALUE[p] + CENTRE[s] * 6 ->+ score
    end
    each s in b.piece[p] & b.side[1 - us]
      VALUE[p] + CENTRE[s] * 6 ->- score
    end
  end
  return score
end

# Keep going while there are captures
fn calm[us: Side](b: Board, alpha: int, beta: int): int
  evaluate[us](b) -> best
  if best >= beta then return best
  var l: Moves
  gen[us, CAPTURES](b, l)
  each i in 0 upto l.n
    b -> next
    play[us](next, l.m[i])
    -calm[1 - us](next, -beta, -max(alpha, best)) -> score
    max(best, score) -> best
    if best >= beta then stop
  end
  return best
end

search think(b: Board)
  moves l: Moves
    gen[us, ALL](b, l)
  end
  play m
    play[us](b, m)
  end
  none
    return if in_check[us](b) then ply - 31000 else 0
  end
  leaf
    return calm[us](b, alpha, beta)
  end
  order m
    return VALUE[b.at[m >> 6 & 63]] * 10 - VALUE[b.at[m & 63]] / 10
  end
end

fn main()
  var b: Board
  set_start(b)
  think[b.turn, PVS](b, 4) -> score
  write("Best move ")
  write_move(think_move)
  say("  score {score}  positions {think_nodes}")
end
` },
  { title: 'Play against your engine', text: ['Chess apps and engines talk in a language called <strong>UCI</strong>: the app sends <code>position</code> and <code>go</code>, and the engine answers <code>bestmove</code>. This program speaks it.', '<code>memory</code> remembers positions already searched, and <code>think_deepen</code> searches deeper and deeper until the time is up: half a second to start a new depth, one second at most.', 'Tap <strong>Play against it</strong>. You are playing an engine you can change.'],
    tryit: 'Change the scores in VALUE or CENTRE, then play it again. Can you make it love its queen?', want: /^$/, board: true, code: `use "chess.drift"

table VALUE[p: Piece]: int = [100, 320, 330, 500, 950, 0, 0]
table CENTRE[s: 64]: int = min(s & 7, 7 - (s & 7)) + min(s >> 3, 7 - (s >> 3))

fn evaluate[us: Side](b: Board): int
  0 -> score
  each p in PAWN to QUEEN
    each s in b.piece[p] & b.side[us]
      VALUE[p] + CENTRE[s] * 6 ->+ score
    end
    each s in b.piece[p] & b.side[1 - us]
      VALUE[p] + CENTRE[s] * 6 ->- score
    end
  end
  return score
end

fn calm[us: Side](b: Board, alpha: int, beta: int): int
  if think_stop then return 0
  evaluate[us](b) -> best
  if best >= beta then return best
  var l: Moves
  gen[us, CAPTURES](b, l)
  each i in 0 upto l.n
    b -> next
    play[us](next, l.m[i])
    -calm[1 - us](next, -beta, -max(alpha, best)) -> score
    max(best, score) -> best
    if best >= beta then stop
  end
  return best
end

search think(b: Board)
  memory b.key, 1 << 18
  win 30000
  moves l: Moves
    gen[us, ALL](b, l)
  end
  play m
    play[us](b, m)
  end
  none
    return if in_check[us](b) then ply - 31000 else 0
  end
  leaf
    return calm[us](b, alpha, beta)
  end
  order m
    return VALUE[b.at[m >> 6 & 63]] * 10 - VALUE[b.at[m & 63]] / 10
  end
  report
    say("info depth {depth} score cp {score} nodes {nodes}")
  end
end

fn main()
  var b: Board
  set_start(b)
  while input_open()
    read_line() -> l
    when word(l, 0)
      is "uci" then say("uciok")
      is "isready" then say("readyok")
      is "position" then set_position(b, l)
      is "go"
        think_deepen[b.turn, PVS](b, 30, 500, 1000, 1)
        write("bestmove ")
        write_move(think_move)
        say("")
      is "quit" then return
    end
  end
end
` },
  { title: 'Where to go next', text: ['You now have a real engine. These ideas make it stronger, roughly in this order:', '<strong>Draws:</strong> add a <code>draw</code> part, so it stops repeating moves when it is winning.', '<strong>More pruning:</strong> the <code>reduce</code>, <code>cut</code> and <code>pass</code> parts let it look much deeper.', '<strong>A neural network:</strong> this program uses the full Drift engine, network included, from the library <code>brain.drift</code>. Try it on a position you like.'],
    tryit: 'Put in a position from one of your own games. Any chess app can copy it as "FEN".', want: /bestmove|score/, code: `use "brain.drift"

fn main()
  set_fen(root, "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3", 0)
  root.key -> game[0]
  1 -> game_n
  show(root)
  start(12, 2000, 3000) -> score
  write("Drift would play ")
  write_move(think_move)
  say("  score {score}")
end
` },
];
if (typeof module !== 'undefined') module.exports = LESSON;
