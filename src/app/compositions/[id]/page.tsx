import CompositionBrowsePage from "@/components/CompositionBrowsePage";
import CompositionDetail from "@/components/CompositionDetail";

type Props = { params: Promise<{ id: string }> };

async function Details({ params }: Props) {
  const { id } = await params;
  return <CompositionDetail key={id} compositionId={id} />;
}

export default function Page({ params }: Props) {
  return (
    <CompositionBrowsePage title="Chi tiết composition">
      <Details params={params} />
    </CompositionBrowsePage>
  );
}
